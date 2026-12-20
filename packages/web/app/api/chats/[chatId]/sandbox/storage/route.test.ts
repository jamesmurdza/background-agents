import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ auth: vi.fn(), chat: vi.fn(), get: vi.fn(), read: vi.fn() }))
vi.mock("@daytonaio/sdk", () => ({ Daytona: class { get = mocks.get } }))
vi.mock("@/lib/db/prisma", () => ({ prisma: { chat: { findUnique: mocks.chat } } }))
vi.mock("@/lib/db/api-helpers", () => ({
  requireAuth: mocks.auth, isAuthError: (value: unknown) => value instanceof Response,
  badRequest: (error: string) => Response.json({ error }, { status: 400 }),
  notFound: (error: string) => Response.json({ error }, { status: 404 }),
  serverConfigError: () => Response.json({ error: "configuration" }, { status: 500 }),
}))
vi.mock("@/lib/sandbox-storage", () => ({ readSandboxStorage: mocks.read }))
import { GET } from "./route"

const request = (id = "sandbox") => new Request(`https://local/api/chats/chat/sandbox/storage?sandboxId=${id}`)
const context = { params: Promise.resolve({ chatId: "chat" }) }
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv("DAYTONA_API_KEY", "test-only")
  mocks.auth.mockResolvedValue({ userId: "owner" })
  mocks.chat.mockResolvedValue({ userId: "owner", sandboxId: "sandbox" })
  mocks.get.mockResolvedValue({ id: "sandbox", state: "started" })
  mocks.read.mockResolvedValue({ filesystems: [] })
})
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

describe("passive sandbox storage probes", () => {
  it("returns uncached capacity only for the owned current sandbox", async () => {
    const response = await GET(request(), context)
    expect(response.status).toBe(200)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    expect(await response.json()).toEqual({ sandboxId: "sandbox", capacity: { filesystems: [] } })
    expect(mocks.read).toHaveBeenCalledOnce()
  })
  it.each(["stopped", "archived", "error", "starting"])("does not start or read a %s sandbox", async (state) => {
    const start = vi.fn()
    const refreshActivity = vi.fn()
    mocks.get.mockResolvedValue({ state, start, refreshActivity })
    expect(await (await GET(request(), context)).json()).toEqual({ sandboxId: "sandbox", capacity: null })
    expect(mocks.read).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    expect(refreshActivity).not.toHaveBeenCalled()
  })
  it("rejects another owner without contacting Daytona", async () => {
    mocks.chat.mockResolvedValue({ userId: "other", sandboxId: "sandbox" })
    expect((await GET(request(), context)).status).toBe(404)
    expect(mocks.get).not.toHaveBeenCalled()
  })
  it("rejects stale sandbox identity", async () => {
    expect((await GET(request("old"), context)).status).toBe(409)
    expect(mocks.get).not.toHaveBeenCalled()
  })
  it("does not recreate a missing sandbox", async () => {
    mocks.get.mockRejectedValue(Object.assign(new Error("Missing"), { statusCode: 404 }))
    expect((await GET(request(), context)).status).toBe(410)
    expect(mocks.read).not.toHaveBeenCalled()
  })
  it("reports an unknown probe failure without claiming the disk is full", async () => {
    vi.spyOn(console, "warn").mockImplementationOnce(() => {})
    mocks.read.mockRejectedValue(new Error("Network failed"))
    const response = await GET(request(), context)
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: "Could not check sandbox storage." })
  })
})
