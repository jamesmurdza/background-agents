import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
const mocks = vi.hoisted(() => ({ sandboxFailure: vi.fn(), auth: vi.fn(), snapshot: vi.fn(), persist: vi.fn(), claim: vi.fn(), release: vi.fn(), abandon: vi.fn(), finalize: vi.fn(), cancel: vi.fn(), failure: vi.fn(), record: vi.fn(), notify: vi.fn(), chat: vi.fn() }))
vi.mock("@daytonaio/sdk", () => ({ Daytona: class { async get() { return { process: { executeCommand: async () => ({ result: "no" }) } } } } }))
vi.mock("@/lib/db/api-helpers", () => ({ requireChatStreamAccess: mocks.auth, isAuthError: (value: unknown) => value instanceof Response }))
vi.mock("@/lib/db/prisma", () => ({ prisma: { chat: { findUnique: mocks.chat } } }))
vi.mock("@/lib/agent-session", () => ({ snapshotBackgroundAgent: mocks.snapshot, finalizeTurn: mocks.finalize, cancelBackgroundAgent: mocks.cancel, formatAgentError: (error: Error) => error.message }))
vi.mock("@/lib/server/turn-ownership", () => ({ claimTurnFinalization: mocks.claim, releaseTurn: mocks.release, abandonFinalization: mocks.abandon }))
vi.mock("@/lib/server/turn-failure", () => ({ readTurnFailure: mocks.failure, recordTurnFailure: mocks.record }))
vi.mock("./_lib/persist-snapshot", () => ({ persistAgentSnapshot: mocks.persist }))
vi.mock("@/lib/db/activity-log", () => ({ logAgentCrash: vi.fn(), logLlmProviderError: vi.fn() }))
vi.mock("@/lib/server/token-metering", () => ({ meterAssistantTurn: vi.fn() }))
vi.mock("@/lib/git/auto-push", () => ({ autoPushChat: vi.fn() }))
vi.mock("@/lib/server/uncommitted-files-warning", () => ({ refreshUncommittedFilesWarning: vi.fn() }))
vi.mock("@/lib/server/turn-completion-notifier", () => ({ notifyTurnCompletion: mocks.notify }))
vi.mock("@/lib/server/turn-secrets", () => ({ releaseTurnSecrets: vi.fn() }))
vi.mock("@/lib/server/sandbox-failure", () => ({ finalizeSandboxFailure: mocks.sandboxFailure }))
import { logAgentCrash } from "@/lib/db/activity-log"
import { GET } from "./route"

const turn = { chatId: "chat", backgroundSessionId: "session", assistantMessageId: "assistant" }
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv("DAYTONA_API_KEY", "test-only")
  vi.spyOn(console, "error").mockImplementation(() => {})
  mocks.auth.mockResolvedValue({ userId: "user", chat: { id: "chat", sandboxId: "sandbox", backgroundSessionId: "session", repo: "__new__", branch: null } })
  mocks.snapshot.mockResolvedValue({ status: "completed", content: "complete answer", toolCalls: [], contentBlocks: [] })
  mocks.persist.mockResolvedValue({ persisted: true })
  mocks.claim.mockResolvedValue("claim")
  mocks.release.mockResolvedValue(true)
  mocks.failure.mockResolvedValue(null)
  mocks.record.mockResolvedValue(true)
  mocks.chat.mockResolvedValue(null)
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers() })
const stream = async () => (await GET(new Request("http://localhost/api/agent/stream?chatId=chat&assistantMessageId=assistant"))).text()

describe("stream finalization durability", () => {
  it("ends with a saved sandbox failure instead of reconnecting forever", async () => {
    const failure = { kind: "disk-full", reason: "Sandbox disk is full", code: "SANDBOX_STORAGE_LOW" }
    mocks.snapshot.mockResolvedValue({ status: "error", content: "last readable output", toolCalls: [], contentBlocks: [], sandboxFailure: failure })
    mocks.sandboxFailure.mockResolvedValue(true)
    const frames = await stream()
    expect(mocks.sandboxFailure).toHaveBeenCalledWith(expect.objectContaining({ turn, failure }))
    expect(frames).toContain("event: complete")
    expect(frames).toContain(failure.reason)
    expect(frames).toContain('"code":"SANDBOX_STORAGE_LOW"')
    expect(frames).toContain("last readable output")
    expect(mocks.sandboxFailure).toHaveBeenCalledWith(expect.objectContaining({ snapshot: expect.objectContaining({ content: "last readable output" }) }))
    expect(mocks.cancel).not.toHaveBeenCalled()
    expect(mocks.snapshot).toHaveBeenCalledTimes(1)
  })

  it("retains the recoverable turn when its final snapshot cannot be saved", async () => {
    mocks.persist.mockResolvedValue({ persisted: false })
    const frames = await stream()
    expect(mocks.release).not.toHaveBeenCalled()
    expect(mocks.abandon).toHaveBeenCalledWith(turn, "claim")
    expect(frames).not.toContain("event: complete")
    expect(frames).toContain("event: error")
  })
  it("saves and releases on a successful finalization", async () => {
    const frames = await stream()
    expect(mocks.persist).toHaveBeenCalledWith(expect.objectContaining({ turn, finalizationClaimId: "claim" }))
    expect(mocks.release).toHaveBeenCalledWith(turn, "claim", "ready", undefined)
    expect(frames).toContain("event: complete")
    const order = ['"phase":"cleaning"', '"phase":"usage"', '"phase":"checking"', "event: complete"].map((frame) => frames.indexOf(frame))
    expect(order.every((index, i) => index >= 0 && (i === 0 || index > order[i - 1]))).toBe(true)
    expect(mocks.persist.mock.invocationCallOrder[0]).toBeLessThan(mocks.finalize.mock.invocationCallOrder[0])
  })
  it("reports the original crash but not an exit after a timeout", async () => {
    mocks.snapshot.mockResolvedValue({ status: "error", errorKind: "crash", error: "exited", content: "", toolCalls: [], contentBlocks: [] })
    expect(await stream()).toContain("event: complete")
    expect(logAgentCrash).toHaveBeenCalledWith("user", expect.objectContaining({ id: "chat" }), "stream", "exited")
    mocks.failure.mockResolvedValue({ reason: "Run exceeded its limit", executionStopped: false })
    expect(await stream()).toContain("event: complete")
    expect(logAgentCrash).toHaveBeenCalledTimes(1)
  })
  it("recovers a cancelled timeout as an error even when the SDK reports completed", async () => {
    mocks.failure.mockResolvedValue({ reason: "Run exceeded its limit", executionStopped: false })
    const frames = await stream()
    expect(mocks.cancel).toHaveBeenCalledWith(expect.anything(), "session", expect.anything(), true)
    expect(mocks.record).toHaveBeenCalledWith(turn, "claim", "Run exceeded its limit", true)
    expect(mocks.release).toHaveBeenCalledWith(turn, "claim", "error", undefined)
    expect(frames).toContain("Run exceeded its limit")
  })
  it("does not release after a failed confirmed-terminal marker write", async () => {
    mocks.failure.mockResolvedValue({ reason: "timeout" })
    mocks.record.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error("Database failed"))
    const frames = await stream()
    expect(mocks.release).not.toHaveBeenCalled()
    expect(frames).toContain("event: error")
  })
  it("does not release or label the agent failed when only the stream transport fails", async () => {
    mocks.snapshot.mockRejectedValue(new Error("transport unavailable"))
    const frames = await stream()
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(mocks.release).not.toHaveBeenCalled()
    expect(frames).toContain("event: error")
  })
  it("keeps the real execution alive after repeated unavailable snapshot reads", async () => {
    vi.useFakeTimers()
    mocks.snapshot.mockResolvedValue({ status: "error", content: "partial", toolCalls: [], contentBlocks: [], transientReadFailure: true })
    const reading = stream()
    await vi.advanceTimersByTimeAsync(6000)
    const frames = await reading
    expect(mocks.snapshot).toHaveBeenCalledTimes(10)
    expect(mocks.cancel).not.toHaveBeenCalled()
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(mocks.release).not.toHaveBeenCalled()
    expect(frames).toContain("event: error")
    expect(frames).not.toContain("event: complete")
  })
})

describe("stream self-close before the function time limit", () => {
  const running = { status: "running", content: "partial", toolCalls: [], contentBlocks: [] }
  it("closes without a complete event while the agent is still running, so the client reconnects", async () => {
    vi.useFakeTimers()
    mocks.snapshot.mockResolvedValue(running)
    let ended = false
    const reading = stream().then((frames) => { ended = true; return frames })
    await vi.advanceTimersByTimeAsync(239_000)
    expect(ended).toBe(false)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(ended).toBe(true)
    const frames = await reading
    expect(frames).toContain('"content":"partial"')
    expect(frames).not.toContain("event: complete")
    expect(frames).not.toContain("event: error")
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(mocks.persist).toHaveBeenLastCalledWith(expect.objectContaining({ turn, finalizationClaimId: undefined }))
  })
  it("does not cut a finalization that started before the self-close point", async () => {
    vi.useFakeTimers()
    mocks.snapshot.mockImplementation(async () => Date.now() < 239_000 ? running : { ...running, status: "completed", content: "complete answer" })
    mocks.finalize.mockImplementation(() => new Promise((resolve) => setTimeout(resolve, 30_000)))
    vi.setSystemTime(0)
    const reading = stream()
    await vi.advanceTimersByTimeAsync(300_000)
    const frames = await reading
    expect(mocks.release).toHaveBeenCalledWith(turn, "claim", "ready", undefined)
    expect(frames).toContain("event: complete")
  })
})

describe("stream web push", () => {
  const notifyChat = { branch: null, repo: "__new__", userId: "user", displayName: "Fix bug" }

  it("sends one push after the complete event, once the turn is released", async () => {
    mocks.chat.mockResolvedValue(notifyChat)
    // Log each SSE frame as the route encodes it, alongside the notify call,
    // to check the push goes out after "complete" rather than before it.
    const log: string[] = []
    const encode = TextEncoder.prototype.encode
    vi.spyOn(TextEncoder.prototype, "encode").mockImplementation(function (this: TextEncoder, input?: string) {
      if (input?.startsWith("event: ")) log.push(input.slice(7, input.indexOf("\n")))
      return encode.call(this, input)
    })
    mocks.notify.mockImplementation(async () => { log.push("notify") })

    const frames = await stream()

    expect(frames).toContain("event: complete")
    expect(mocks.notify).toHaveBeenCalledTimes(1)
    expect(mocks.notify).toHaveBeenCalledWith({ userId: "user", chatId: "chat", chatName: "Fix bug", status: "completed", push: undefined })
    expect(log).toContain("complete")
    expect(log.indexOf("notify")).toBeGreaterThan(log.indexOf("complete"))
    expect(mocks.release.mock.invocationCallOrder[0]).toBeLessThan(mocks.notify.mock.invocationCallOrder[0])
  })

  it("sends nothing when another finalizer holds the claim", async () => {
    mocks.chat.mockResolvedValue(notifyChat)
    mocks.claim.mockResolvedValue(null)
    await stream()
    expect(mocks.notify).not.toHaveBeenCalled()
  })

  it("sends nothing when release no longer owns the turn", async () => {
    mocks.chat.mockResolvedValue(notifyChat)
    mocks.release.mockResolvedValue(false)
    await stream()
    expect(mocks.notify).not.toHaveBeenCalled()
  })
})
