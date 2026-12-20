import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findChats: vi.fn(), monitor: vi.fn(), stop: vi.fn(), stopInteractive: vi.fn(),
  finalize: vi.fn(), markError: vi.fn(), credit: vi.fn(),
}))
vi.mock("@daytonaio/sdk", () => ({ Daytona: class {} }))
vi.mock("@/lib/db/prisma", () => ({ prisma: {
  scheduledJob: { findMany: async () => [] },
  scheduledJobRun: { findMany: async () => [] },
  chat: { findMany: mocks.findChats },
} }))
vi.mock("@/lib/db/activity-log", () => ({ logLlmProviderError: vi.fn() }))
vi.mock("@/lib/db/usage-limit", () => ({ UsageLimitError: class extends Error {} }))
vi.mock("./_lib/monitor", () => ({ monitorAgent: mocks.monitor, stopAgent: mocks.stop, stopInteractiveAgent: mocks.stopInteractive }))
vi.mock("./_lib/interactive", () => ({ finalizeInteractiveChat: mocks.finalize, markChatError: mocks.markError, stopInteractiveChat: mocks.stopInteractive }))
vi.mock("./_lib/credit-guard", () => ({ creditBudgetExhausted: mocks.credit, CREDIT_GUARD_STOP_REASON: "Out of credits" }))
vi.mock("./_lib/scheduled", () => ({ startJobExecution: vi.fn(), finalizeScheduledRun: vi.fn(), failScheduledRun: vi.fn() }))
import { GET } from "./route"
import { logLlmProviderError } from "@/lib/db/activity-log"

const snapshot = { status: "completed", content: "full answer", toolCalls: [], contentBlocks: [] }
const chat = { id: "chat", userId: "user", agent: "opencode", sandboxId: "sandbox", backgroundSessionId: "background", activeAssistantMessageId: "assistant", messages: [{ id: "assistant", createdAt: new Date(Date.now() - 60 * 60 * 1000) }], user: { isAdmin: false, settings: {} } }
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv("DAYTONA_API_KEY", "test-key-not-used")
  vi.stubEnv("CRON_SECRET", "")
  mocks.findChats.mockResolvedValue([chat])
  mocks.finalize.mockResolvedValue(true)
  mocks.markError.mockResolvedValue(true)
  mocks.credit.mockResolvedValue(false)
})
afterEach(() => { vi.unstubAllEnvs() })
describe("interactive lifecycle recovery", () => {
  it("does not attribute sandbox failures to the LLM provider", async () => {
    mocks.monitor.mockImplementationOnce(async (_id, _session, _daytona, handlers) => {
      const failure = { ...snapshot, status: "error", sandboxFailure: { kind: "disk-full", reason: "Sandbox disk is full" } }
      await handlers.onError("Sandbox disk is full", undefined, failure)
      return failure
    })
    await GET(new Request("http://localhost/api/cron/agent-lifecycle"))
    expect(logLlmProviderError).not.toHaveBeenCalled()
    expect(mocks.markError).toHaveBeenCalledOnce()
  })
  it("recovers an expired prepared launch through the claimed stop finalizer", async () => {
    mocks.monitor.mockResolvedValue({ ...snapshot, status: "running", startupPending: true, startupPreparedAt: Date.now() - 180_000 })
    mocks.stopInteractive.mockResolvedValue(true)
    await GET(new Request("http://localhost/api/cron/agent-lifecycle"))
    expect(mocks.stopInteractive).toHaveBeenCalledWith(chat, expect.stringContaining("startup timed out"), expect.anything(), { onlyIfStartupPending: true })
    expect(mocks.credit).not.toHaveBeenCalled()
  })

  it.each([Date.now(), Date.now() + 60_000, NaN, undefined])("does not expire an unproven startup deadline %s", async (preparedAt) => {
    mocks.monitor.mockResolvedValue({ ...snapshot, status: "running", startupPending: true, startupPreparedAt: preparedAt })
    await GET(new Request("http://localhost/api/cron/agent-lifecycle"))
    expect(mocks.stopInteractive).not.toHaveBeenCalled()
    expect(mocks.credit).not.toHaveBeenCalled()
  })

  it.each([true, false])("reads completed output before timeout, even when saving succeeds=%s", async (saved) => {
    mocks.finalize.mockResolvedValue(saved)
    mocks.monitor.mockImplementation(async (_s, _b, _d, handlers) => {
      await handlers.onComplete(snapshot)
      return snapshot
    })
    const result = await (await GET(new Request("http://localhost/api/cron/agent-lifecycle"))).json()
    expect(mocks.finalize).toHaveBeenCalled()
    expect(mocks.stop).not.toHaveBeenCalled()
    expect(mocks.stopInteractive).not.toHaveBeenCalled()
    expect(mocks.markError).not.toHaveBeenCalled()
    expect(result.timedOutInteractive).toBe(0)
    expect(result.completedInteractive).toBe(saved ? 1 : 0)
  })
  it("does not act on an unreadable session that's still within its time budget", async () => {
    const freshChat = { ...chat, messages: [{ id: "assistant", createdAt: new Date() }] }
    mocks.findChats.mockResolvedValue([freshChat])
    mocks.monitor.mockResolvedValue(undefined)
    await GET(new Request("http://localhost/api/cron/agent-lifecycle"))
    expect(mocks.stop).not.toHaveBeenCalled()
    expect(mocks.stopInteractive).not.toHaveBeenCalled()
    expect(mocks.markError).not.toHaveBeenCalled()
  })
  it("closes out a session that's unreadable AND past its hard timeout, instead of retrying it forever", async () => {
    // chat's assistant message is 60 minutes old (see fixture above), past the 25-minute default.
    mocks.monitor.mockResolvedValue(undefined)
    const result = await (await GET(new Request("http://localhost/api/cron/agent-lifecycle"))).json()
    expect(mocks.stopInteractive).not.toHaveBeenCalled()
    expect(mocks.markError).toHaveBeenCalledWith(
      chat,
      expect.stringContaining("minute limit"),
      expect.anything(),
      expect.objectContaining({ status: "error" })
    )
    expect(result.timedOutInteractive).toBe(1)
  })
  it("does not mark an active turn stopped if cancellation fails", async () => {
    mocks.monitor.mockResolvedValue({ ...snapshot, status: "running" })
    mocks.stopInteractive.mockRejectedValue(new Error("Cancellation failed"))
    const result = await (await GET(new Request("http://localhost/api/cron/agent-lifecycle"))).json()
    expect(mocks.markError).not.toHaveBeenCalled()
    expect(result.errors).toHaveLength(1)
  })
  it("delegates timeout to the claimed stop-and-save finalizer", async () => {
    mocks.monitor.mockResolvedValue({ ...snapshot, status: "running" })
    mocks.stopInteractive.mockResolvedValue(true)
    const result = await (await GET(new Request("http://localhost/api/cron/agent-lifecycle"))).json()
    expect(mocks.stopInteractive).toHaveBeenCalledWith(chat, expect.stringContaining("minute limit"), expect.anything())
    expect(result.timedOutInteractive).toBe(1)
  })
})
