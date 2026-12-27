import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Daytona, Sandbox } from "@daytonaio/sdk"
import { finalizeSandboxFailure } from "./sandbox-failure"

const mocks = vi.hoisted(() => ({
  claim: vi.fn(), release: vi.fn(), abandon: vi.fn(), record: vi.fn(), persist: vi.fn(), detach: vi.fn(), meter: vi.fn(), cancel: vi.fn(), chat: vi.fn(), message: vi.fn(), notice: vi.fn(), notify: vi.fn(),
}))
vi.mock("./turn-ownership", () => ({ claimTurnFinalization: mocks.claim, releaseTurn: mocks.release, abandonFinalization: mocks.abandon }))
vi.mock("./turn-failure", () => ({ recordTurnFailure: mocks.record }))
vi.mock("@/lib/db/prisma", () => ({ prisma: {
  chat: { findUniqueOrThrow: mocks.chat }, message: { findUnique: mocks.message, upsert: mocks.notice },
} }))
vi.mock("./token-metering", () => ({ meterAssistantTurn: mocks.meter }))
vi.mock("@/lib/agent-session", () => ({ cancelBackgroundAgent: mocks.cancel }))
vi.mock("@/app/api/agent/stream/_lib/persist-snapshot", () => ({ persistAgentSnapshot: mocks.persist }))

vi.mock("./turn-secrets", () => ({ releaseTurnSecrets: mocks.detach }))
vi.mock("./turn-completion-notifier", () => ({ notifyTurnCompletion: mocks.notify }))
const daytona = {} as Daytona
const turn = { chatId: "chat", backgroundSessionId: "session", assistantMessageId: "assistant" }
const failure = { kind: "disk-full" as const, reason: "Sandbox disk is full" }
const snapshot = { status: "running" as const, content: "partial output", contentBlocks: [], toolCalls: [], sessionId: "native" }
beforeEach(() => {
  vi.resetAllMocks()
  mocks.chat.mockResolvedValue({ userId: "owner", agent: "claude", sessionId: "saved-session" })
  mocks.message.mockResolvedValue({ metadata: {} })
  mocks.cancel.mockRejectedValue(new Error("Toolbox unreachable"))
  mocks.claim.mockResolvedValue("claim")
  mocks.record.mockResolvedValue(true)
  mocks.persist.mockResolvedValue({ persisted: true })
  mocks.release.mockResolvedValue(true)
})

describe("confirmed sandbox failure finalization", () => {
  it("saves output before stopping through the control plane, then releases with a durable error", async () => {
    const stop = vi.fn(async () => {})
    const sandbox = { state: "started", refreshData: async () => {}, stop } as unknown as Sandbox
    expect(await finalizeSandboxFailure({ daytona, turn, sandbox, failure, snapshot })).toBe(true)
    expect(stop).toHaveBeenCalledWith(30)
    expect(mocks.meter.mock.invocationCallOrder[0]).toBeLessThan(stop.mock.invocationCallOrder[0])
    expect(mocks.notice.mock.invocationCallOrder[0]).toBeLessThan(mocks.release.mock.invocationCallOrder[0])
    expect(mocks.notice.mock.calls[0][0].create.content).toBe("Agent stopped: Sandbox disk is full")
    expect(mocks.persist.mock.invocationCallOrder[0]).toBeLessThan(stop.mock.invocationCallOrder[0])
    expect(mocks.detach.mock.invocationCallOrder[0]).toBeLessThan(mocks.release.mock.invocationCallOrder[0])
    expect(mocks.record).toHaveBeenCalledWith(turn, "claim", failure.reason, false, "SANDBOX_STORAGE_LOW")
    expect(mocks.record).toHaveBeenLastCalledWith(turn, "claim", failure.reason, true, "SANDBOX_STORAGE_LOW")
    expect(mocks.release).toHaveBeenCalledWith(turn, "claim", "error", "native", { pauseQueue: true })
    expect(mocks.abandon).not.toHaveBeenCalled()
  })
  it("keeps terminals alive when scoped cancellation succeeds", async () => {
    mocks.cancel.mockResolvedValue(undefined)
    const stop = vi.fn()
    const sandbox = { state: "started", refreshData: async () => {}, stop } as unknown as Sandbox
    expect(await finalizeSandboxFailure({ daytona, turn, sandbox, failure, snapshot })).toBe(true)
    expect(stop).not.toHaveBeenCalled()
    expect(mocks.cancel).toHaveBeenCalledWith(sandbox, "session", { repoPath: "/home/daytona/project" }, true, false)
    expect(mocks.meter).toHaveBeenCalledTimes(2)
  })
  it("uses persisted session identity when the snapshot cannot be read", async () => {
    const sandbox = { state: "started", refreshData: async () => {}, stop: vi.fn() } as unknown as Sandbox
    await finalizeSandboxFailure({ daytona, turn, sandbox, failure })
    expect(mocks.meter).toHaveBeenCalledWith(sandbox, expect.objectContaining({ sessionId: "saved-session", messageId: "assistant" }))
  })
  it("retains ownership when the transcript error cannot be saved", async () => {
    mocks.notice.mockRejectedValueOnce(new Error("Database unavailable"))
    await expect(finalizeSandboxFailure({ daytona, turn, failure })).rejects.toThrow("Database unavailable")
    expect(mocks.release).not.toHaveBeenCalled()
    expect(mocks.abandon).toHaveBeenCalled()
  })
  it.each(["stop", "persist", "marker", "release"])("retains the turn when %s fails", async (stage) => {
    const stop = vi.fn(async () => {})
    const sandbox = { state: "started", refreshData: async () => {}, stop } as unknown as Sandbox
    if (stage === "stop") stop.mockRejectedValue(new Error("Stop unconfirmed"))
    if (stage === "persist") mocks.persist.mockResolvedValue({ persisted: false })
    if (stage === "marker") mocks.record.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    if (stage === "release") mocks.release.mockResolvedValue(false)
    const result = finalizeSandboxFailure({ daytona, turn, sandbox, failure, snapshot })
    if (stage === "stop") await expect(result).rejects.toThrow("Stop unconfirmed")
    else expect(await result).toBe(false)
    expect(mocks.abandon).toHaveBeenCalledWith(turn, "claim")
    if (stage !== "release") expect(mocks.release).not.toHaveBeenCalled()
  })
  it.each([undefined, { ...snapshot, content: "" }])("keeps saved database output when no fresh output is available", async (snapshot) => {
    expect(await finalizeSandboxFailure({ daytona, turn, failure, snapshot })).toBe(true)
    expect(mocks.persist).not.toHaveBeenCalled()
  })
  it("does not affect a sandbox when another finalizer owns the turn", async () => {
    mocks.claim.mockResolvedValue(null)
    const stop = vi.fn()
    expect(await finalizeSandboxFailure({ daytona, turn, failure, sandbox: { stop } as unknown as Sandbox })).toBe(false)
    expect(stop).not.toHaveBeenCalled()
    expect(mocks.record).not.toHaveBeenCalled()
  })
})

describe("sandbox failure notification", () => {
  const sandbox = () => ({ state: "started", refreshData: async () => {}, stop: vi.fn(async () => {}) }) as unknown as Sandbox

  it("sends exactly one 'Agent failed' push after it releases the turn", async () => {
    mocks.chat.mockResolvedValue({ userId: "owner", agent: "claude", sessionId: "saved-session", displayName: "Fix bug" })
    expect(await finalizeSandboxFailure({ daytona, turn, sandbox: sandbox(), failure, snapshot })).toBe(true)
    expect(mocks.notify).toHaveBeenCalledTimes(1)
    expect(mocks.notify).toHaveBeenCalledWith({ userId: "owner", chatId: "chat", chatName: "Fix bug", status: "error" })
    expect(mocks.release.mock.invocationCallOrder[0]).toBeLessThan(mocks.notify.mock.invocationCallOrder[0])
  })

  it("sends nothing when the finalization claim is lost", async () => {
    mocks.claim.mockResolvedValue(null)
    expect(await finalizeSandboxFailure({ daytona, turn, sandbox: sandbox(), failure, snapshot })).toBe(false)
    expect(mocks.notify).not.toHaveBeenCalled()
  })

  it("sends nothing when release no longer owns the turn", async () => {
    mocks.release.mockResolvedValue(false)
    expect(await finalizeSandboxFailure({ daytona, turn, sandbox: sandbox(), failure, snapshot })).toBe(false)
    expect(mocks.notify).not.toHaveBeenCalled()
  })
})
