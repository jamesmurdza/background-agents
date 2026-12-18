import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
const mocks = vi.hoisted(() => ({
  auth: vi.fn(), chat: vi.fn(), reserve: vi.fn(), get: vi.fn(), start: vi.fn(), clean: vi.fn(),
}))
vi.mock("@daytonaio/sdk", () => ({ Daytona: class { get = mocks.get } }))
vi.mock("@/lib/db/prisma", () => ({ prisma: { chat: { findUnique: mocks.chat, updateMany: mocks.reserve } } }))
vi.mock("@/lib/db/api-helpers", () => ({
  requireAuth: mocks.auth, isAuthError: (value: unknown) => value instanceof Response,
  badRequest: (error: string) => Response.json({ error }, { status: 400 }),
  notFound: (error: string) => Response.json({ error }, { status: 404 }),
  serverConfigError: () => Response.json({ error: "configuration" }, { status: 500 }),
  internalError: (error: Error) => Response.json({ error: error.message }, { status: 500 }),
}))
vi.mock("@/lib/sandbox", () => ({ ensureSandboxStarted: mocks.start }))
vi.mock("@/lib/sandbox-cleanup", () => ({ cleanSandboxCaches: mocks.clean }))
import { POST } from "./route"
const request = (sandboxId = "sandbox") => new Request("https://local/api/chats/chat/sandbox/cleanup", {
  method: "POST", body: JSON.stringify({ sandboxId }),
})
const context = { params: Promise.resolve({ chatId: "chat" }) }
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv("DAYTONA_API_KEY", "test-only")
  mocks.auth.mockResolvedValue({ userId: "owner" })
  mocks.chat.mockResolvedValue({ userId: "owner", sandboxId: "sandbox" })
  mocks.reserve.mockResolvedValue({ count: 1 })
  mocks.get.mockResolvedValue({ id: "sandbox" })
  mocks.clean.mockResolvedValue({ readyToRetry: true, removedCaches: [] })
})
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

describe("owner-requested sandbox cleanup", () => {
  it("reserves the idle chat, recovers the same sandbox, cleans, and releases only its reservation", async () => {
    const response = await POST(request(), context)
    expect(response.status).toBe(200)
    expect(mocks.reserve.mock.calls[0][0]).toMatchObject({
      where: { userId: "owner", sandboxId: "sandbox", backgroundSessionId: null, activeAssistantMessageId: null },
      data: { queueDispatchId: expect.stringMatching(/^cleanup:/) },
    })
    expect(mocks.start).toHaveBeenCalledWith({ id: "sandbox" }, expect.any(Number), { installTools: false })
    expect(mocks.start.mock.calls[0][1]).toBeGreaterThan(30)
    expect(mocks.start.mock.calls[0][1]).toBeLessThanOrEqual(120)
    expect(mocks.reserve.mock.calls[0][0].data).not.toHaveProperty("queuePaused")
    expect(mocks.reserve.mock.calls[1][0].data).not.toHaveProperty("queuePaused")
    expect(mocks.clean).toHaveBeenCalledWith({ id: "sandbox" })
    expect(mocks.reserve.mock.calls[1][0]).toMatchObject({
      where: { queueDispatchId: mocks.reserve.mock.calls[0][0].data.queueDispatchId },
      data: { queueDispatchId: null },
    })
  })
  it("keeps unsafe capacity from resuming queued prompts", async () => {
    mocks.clean.mockResolvedValue({ readyToRetry: false })
    expect((await POST(request(), context)).status).toBe(200)
    expect(mocks.reserve.mock.calls[1][0].data).toEqual({ queueDispatchId: null, queuePaused: true })
  })
  it("rejects another user's chat before accessing Daytona", async () => {
    mocks.chat.mockResolvedValue({ userId: "other", sandboxId: "sandbox" })
    expect((await POST(request(), context)).status).toBe(404)
    expect(mocks.reserve).not.toHaveBeenCalled()
    expect(mocks.get).not.toHaveBeenCalled()
  })
  it("rejects a changed sandbox instead of cleaning the replacement", async () => {
    expect((await POST(request("old-sandbox"), context)).status).toBe(400)
    expect(mocks.get).not.toHaveBeenCalled()
  })
  it("rejects an active send or another cleanup reservation", async () => {
    mocks.reserve.mockResolvedValue({ count: 0 })
    expect((await POST(request(), context)).status).toBe(409)
    expect(mocks.start).not.toHaveBeenCalled()
    expect(mocks.clean).not.toHaveBeenCalled()
  })
  it("does not recreate a missing sandbox", async () => {
    mocks.get.mockRejectedValue(Object.assign(new Error("Missing"), { statusCode: 404 }))
    expect((await POST(request(), context)).status).toBe(410)
    expect(mocks.clean).not.toHaveBeenCalled()
    expect(mocks.reserve).toHaveBeenCalledTimes(2)
  })
  it.each(["recovery", "cleanup"])("releases the reservation when %s fails", async (stage) => {
    vi.spyOn(console, "error").mockImplementationOnce(() => {})
    if (stage === "recovery") mocks.start.mockRejectedValue(new Error("Recovery failed"))
    else mocks.clean.mockRejectedValue(new Error("Cleanup failed"))
    expect((await POST(request(), context)).status).toBe(503)
    expect(mocks.reserve).toHaveBeenCalledTimes(2)
  })
  it("does not expose SDK error messages", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    mocks.start.mockRejectedValueOnce(new Error("Private SDK response with test-secret"))
    const response = await POST(request(), context)
    expect(response.status).toBe(503)
    expect(JSON.stringify(await response.json())).not.toContain("test-secret")
  })
})
