import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Daytona, Sandbox } from "@daytonaio/sdk"
import { finalizeSandboxFailure } from "./sandbox-failure"

const mocks = vi.hoisted(() => ({
  claim: vi.fn(), release: vi.fn(), abandon: vi.fn(), record: vi.fn(), persist: vi.fn(), detach: vi.fn(),
}))
vi.mock("./turn-ownership", () => ({ claimTurnFinalization: mocks.claim, releaseTurn: mocks.release, abandonFinalization: mocks.abandon }))
vi.mock("./turn-failure", () => ({ recordTurnFailure: mocks.record }))
vi.mock("@/lib/db/prisma", () => ({ prisma: {} }))
vi.mock("@/app/api/agent/stream/_lib/persist-snapshot", () => ({ persistAgentSnapshot: mocks.persist }))

vi.mock("./turn-secrets", () => ({ releaseTurnSecrets: mocks.detach }))
const daytona = {} as Daytona
const turn = { chatId: "chat", backgroundSessionId: "session", assistantMessageId: "assistant" }
const failure = { kind: "disk-full" as const, reason: "Sandbox disk is full" }
const snapshot = { status: "running" as const, content: "partial output", contentBlocks: [], toolCalls: [], sessionId: "native" }
beforeEach(() => {
  vi.resetAllMocks()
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
    expect(mocks.persist.mock.invocationCallOrder[0]).toBeLessThan(stop.mock.invocationCallOrder[0])
    expect(mocks.detach.mock.invocationCallOrder[0]).toBeLessThan(mocks.release.mock.invocationCallOrder[0])
    expect(mocks.record).toHaveBeenLastCalledWith(turn, "claim", failure.reason, true)
    expect(mocks.release).toHaveBeenCalledWith(turn, "claim", "error", "native", { pauseQueue: true })
    expect(mocks.abandon).not.toHaveBeenCalled()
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
