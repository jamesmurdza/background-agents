import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
const mocks = vi.hoisted(() => ({ ensure: vi.fn(), update: vi.fn(), status: "running" }))
vi.mock("@daytonaio/sdk", () => ({ Daytona: class {} }))
vi.mock("@/lib/sandbox", () => ({ ensureSandboxRunning: mocks.ensure }))
vi.mock("@/lib/sandbox-resources", () => ({ sanitizeInitialResources: async () => undefined }))
vi.mock("@/lib/db/prisma", () => ({ prisma: { chat: { updateMany: mocks.update } } }))
vi.mock("@/lib/db/api-helpers", () => ({ requireAuth: async () => ({ userId: "owner" }), isAuthError: () => false,
  getChatWithAuth: async () => ({ id: "chat", repo: "__new__", sandboxId: "sandbox", status: mocks.status }), getGitHubToken: async () => null,
  notFound: () => new Response(null, { status: 404 }), serverConfigError: () => new Response(null, { status: 500 }),
  internalError: () => new Response(null, { status: 500 }),
}))
import { POST } from "./route"
beforeEach(() => {
  vi.resetAllMocks(); vi.stubEnv("DAYTONA_API_KEY", "test-only")
  mocks.ensure.mockRejectedValue(new Error("Sandbox start failed"))
  mocks.update.mockImplementation(async ({ where, data }) => {
    if (!where.status.in.includes(mocks.status)) return { count: 0 }
    mocks.status = data.status
    return { count: 1 }
  })
})
afterEach(() => { vi.unstubAllEnvs() })
describe("auxiliary sandbox ensure status ownership", () => {
  it.each(["running", "creating", "pending", "ready"])("preserves active turns on an ensure failure from %s", async (status) => {
    mocks.status = status
    const response = await POST(new Request("https://local", { method: "POST", body: "{}" }), { params: Promise.resolve({ chatId: "chat" }) })
    expect(response.status).toBe(500)
    expect(mocks.status).toBe(status === "running" ? "running" : "error")
  })
  it("does not overwrite a turn that starts after the initial chat read", async () => {
    mocks.status = "ready"
    mocks.ensure.mockImplementationOnce(async () => { mocks.status = "running"; throw new Error("Start failed") })
    await POST(new Request("https://local", { method: "POST", body: "{}" }), { params: Promise.resolve({ chatId: "chat" }) })
    expect(mocks.status).toBe("running")
  })
})
