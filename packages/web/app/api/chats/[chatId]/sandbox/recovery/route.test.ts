import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
const mocks = vi.hoisted(() => ({ auth: vi.fn(), chat: vi.fn(), update: vi.fn(), get: vi.fn(), start: vi.fn(), capacity: vi.fn(), create: vi.fn(), token: vi.fn(), message: vi.fn(), remove: vi.fn() }))
vi.mock("@daytonaio/sdk", () => ({ Daytona: class { get = mocks.get } }))
vi.mock("@/lib/db/api-helpers", () => ({ requireAuth: mocks.auth, isAuthError: (v: unknown) => v instanceof Response,
  getGitHubToken: mocks.token, badRequest: (error: string) => Response.json({ error }, { status: 400 }),
  notFound: (error: string) => Response.json({ error }, { status: 404 }), serverConfigError: () => Response.json({}, { status: 500 }) }))
vi.mock("@/lib/db/prisma", () => {
  const tx = { chat: { findUnique: mocks.chat, updateMany: mocks.update }, message: { create: mocks.message } }
  return { prisma: { ...tx, $transaction: (fn: (value: typeof tx) => unknown) => fn(tx) } }
})
vi.mock("@/lib/sandbox", () => ({ ensureSandboxStarted: mocks.start, createSandboxForChat: mocks.create, deleteSandboxQuietly: mocks.remove }))
vi.mock("@/lib/sandbox-storage", () => ({ verifySandboxStorage: mocks.capacity }))
import { GET, POST } from "./route"
const context = { params: Promise.resolve({ chatId: "chat" }) }
const req = (action = "recover", sandboxId = "old", confirmDataLoss = false) => new Request("https://local/api/chats/chat/sandbox/recovery", {
  method: "POST", body: JSON.stringify({ action, sandboxId, confirmDataLoss }),
})
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv("DAYTONA_API_KEY", "test-only")
  mocks.auth.mockResolvedValue({ userId: "owner" })
  mocks.chat.mockResolvedValue({ id: "chat", userId: "owner", sandboxId: "old", repo: "owner/repo", branch: "agent/work", baseBranch: "main" })
  mocks.update.mockResolvedValue({ count: 1 })
  mocks.get.mockResolvedValue({ state: "error", recoverable: true })
  mocks.token.mockResolvedValue("test-only")
  mocks.create.mockResolvedValue({ sandboxId: "new", branch: "agent/work", branchRestored: true })
})
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })
describe("recovery-first sandbox actions", () => {
  it("checks state without starting or replacing anything", async () => {
    const response = await GET(new Request("https://local?sandboxId=old"), context)
    expect(await response.json()).toEqual({ state: "error", recoverable: true })
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    expect(mocks.start).not.toHaveBeenCalled()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.remove).not.toHaveBeenCalled()
  })
  it("recovers in place and verifies capacity without sending a prompt", async () => {
    expect((await POST(req(), context)).status).toBe(200)
    expect(mocks.start).toHaveBeenCalledWith(expect.objectContaining({ recoverable: true }), 120, { installTools: false })
    expect(mocks.capacity).toHaveBeenCalledOnce()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.remove).not.toHaveBeenCalled()
  })
  it("rejects another owner and stale sandbox identities", async () => {
    expect((await POST(req("recover", "stale"), context)).status).toBe(400)
    mocks.auth.mockResolvedValue({ userId: "other" })
    expect((await POST(req(), context)).status).toBe(404)
    expect(mocks.get).not.toHaveBeenCalled()
  })
  it("requires idle ownership and an explicit data-loss acknowledgement", async () => {
    expect((await POST(req("replace"), context)).status).toBe(400)
    mocks.update.mockResolvedValue({ count: 0 })
    expect((await POST(req("replace", "old", true), context)).status).toBe(409)
    expect(mocks.create).not.toHaveBeenCalled()
  })
  it.each([{ state: "error", recoverable: true }, { state: "started", recoverable: false }, { state: "error", recoverable: undefined }])("refuses replacement without confirmed unrecoverability: %j", async (state) => {
    mocks.get.mockResolvedValue(state)
    expect((await POST(req("replace", "old", true), context)).status).toBe(409)
    expect(mocks.create).not.toHaveBeenCalled()
  })
  it("replaces only with consent, preserves history, restores remote work, and retains the old sandbox", async () => {
    const remove = vi.fn()
    mocks.get.mockResolvedValue({ state: "error", recoverable: false, delete: remove })
    expect((await POST(req("replace", "old", true), context)).status).toBe(200)
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ newBranch: "agent/work", restoreExistingBranch: true }))
    expect(mocks.update.mock.calls[1][0]).toMatchObject({ where: { sandboxId: "old", queueDispatchId: expect.stringMatching(/^replace:/) },
      data: { sandboxId: "new", sessionId: null, backgroundSessionId: null, activeAssistantMessageId: null, queuePaused: true, status: "ready" } })
    expect(mocks.message).toHaveBeenCalledOnce()
    expect(remove).not.toHaveBeenCalled()
    expect(mocks.remove).not.toHaveBeenCalled()
  })
  it.each(["attachment", "message"])("deletes only the new sandbox when the replacement %s fails", async (stage) => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const removeOld = vi.fn()
    mocks.get.mockResolvedValue({ state: "error", recoverable: false, delete: removeOld })
    if (stage === "attachment") mocks.update.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 })
    else mocks.message.mockRejectedValueOnce(new Error("Message insert failed"))

    expect((await POST(req("replace", "old", true), context)).status).toBe(503)
    expect(mocks.remove).toHaveBeenCalledOnce()
    expect(mocks.remove).toHaveBeenCalledWith(expect.objectContaining({ get: mocks.get }), "new")
    expect(removeOld).not.toHaveBeenCalled()
    expect(mocks.update.mock.calls.at(-1)?.[0]).toMatchObject({ data: { queueDispatchId: null } })
    expect(mocks.remove.mock.invocationCallOrder[0]).toBeLessThan(mocks.update.mock.invocationCallOrder.at(-1)!)
  })
  it("does not replace on transient errors and releases its reservation", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    mocks.get.mockRejectedValue(new Error("Network unavailable"))
    expect((await POST(req("replace", "old", true), context)).status).toBe(503)
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.remove).not.toHaveBeenCalled()
    expect(mocks.update.mock.calls.at(-1)?.[0]).toMatchObject({ data: { queueDispatchId: null } })
  })
})
