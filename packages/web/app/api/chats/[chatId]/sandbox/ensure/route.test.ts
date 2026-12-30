import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
const mocks = vi.hoisted(() => ({ ensure: vi.fn(), update: vi.fn(), internalError: vi.fn(), push: vi.fn(), status: "running", repo: "__new__", creationClaim: null as string | null }))
vi.mock("@daytonaio/sdk", () => ({ Daytona: class {} }))
vi.mock("@/lib/sandbox", () => ({ ensureSandboxRunning: mocks.ensure }))
vi.mock("@/lib/git/auto-push", () => ({ autoPushChat: mocks.push }))
vi.mock("@/lib/sandbox-resources", () => ({ sanitizeInitialResources: async () => undefined }))
vi.mock("@/lib/db/prisma", () => ({ prisma: { chat: { updateMany: mocks.update } } }))
vi.mock("@/lib/db/api-helpers", () => ({ requireAuth: async () => ({ userId: "owner" }), isAuthError: () => false,
  getChatWithAuth: async () => ({ id: "chat", repo: mocks.repo, sandboxId: "sandbox", status: mocks.status }), getGitHubToken: async () => null,
  notFound: () => new Response(null, { status: 404 }), serverConfigError: () => new Response(null, { status: 500 }),
  internalError: mocks.internalError,
}))
import { POST } from "./route"
beforeEach(() => {
  vi.resetAllMocks(); vi.stubEnv("DAYTONA_API_KEY", "test-only")
  mocks.creationClaim = null
  mocks.repo = "__new__"
  mocks.ensure.mockRejectedValue(new Error("Sandbox start failed"))
  mocks.internalError.mockImplementation(() => new Response(null, { status: 500 }))
  mocks.update.mockImplementation(async ({ where, data }) => {
    if (where.sandboxCreationClaimId === null && mocks.creationClaim !== null) return { count: 0 }
    if (typeof where.status === "string" ? where.status !== mocks.status : !where.status.in.includes(mocks.status)) return { count: 0 }
    mocks.status = data.status
    return { count: 1 }
  })
})
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })
describe("auxiliary sandbox ensure status ownership", () => {
  it("does not change status while another request owns sandbox creation", async () => {
    mocks.status = "creating"; mocks.creationClaim = "live-creator"
    expect((await POST(new Request("https://local", { method: "POST", body: "{}" }), { params: Promise.resolve({ chatId: "chat" }) })).status).toBe(500)
    expect(mocks.status).toBe("creating")
  })
  it("returns the original failure when persisting the error status fails", async () => {
    const error = new Error("Sandbox start failed")
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    mocks.ensure.mockRejectedValueOnce(error)
    mocks.update.mockRejectedValueOnce(new Error("Database unavailable"))
    const response = await POST(new Request("https://local", { method: "POST", body: "{}" }), { params: Promise.resolve({ chatId: "chat" }) })
    expect(response.status).toBe(500)
    expect(mocks.internalError).toHaveBeenCalledWith(error)
    expect(log).toHaveBeenCalledWith("[sandbox-ensure] Could not persist error status:", expect.objectContaining({ chatId: "chat", sandboxId: "sandbox" }))
  })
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
describe("auxiliary sandbox ensure for a materialized draft", () => {
  const ensured = { sandboxId: "sandbox", branch: "agent/x", previewUrlPattern: null, createdSandbox: true }
  const post = (body: unknown) => POST(new Request("https://local", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ chatId: "chat" }) })
  it("releases the draft's creating status once the sandbox is up", async () => {
    mocks.status = "creating"; mocks.ensure.mockResolvedValue(ensured)
    expect((await post({ releaseDraftCreating: true })).status).toBe(200)
    expect(mocks.status).toBe("ready")
  })
  it("leaves a creating status it was not asked to release (e.g. an in-flight send)", async () => {
    mocks.status = "creating"; mocks.ensure.mockResolvedValue(ensured)
    expect((await post({})).status).toBe(200)
    expect(mocks.status).toBe("creating")
  })
  it("pushes the new branch when asked, so a git command right away sees it on GitHub", async () => {
    mocks.repo = "owner/repo"; mocks.status = "creating"
    mocks.ensure.mockResolvedValue({ ...ensured, sandbox: { id: "sandbox" }, repoName: "project" })
    expect((await post({ releaseDraftCreating: true, publishBranch: true })).status).toBe(200)
    expect(mocks.push).toHaveBeenCalledWith(expect.objectContaining({
      chatId: "chat", userId: "owner", branch: "agent/x", repoPath: "/home/daytona/project",
    }))
  })
  it.each([
    ["not asked", "owner/repo", {}],
    ["a local repository with no remote", "__new__", { publishBranch: true }],
  ])("does not push when %s", async (_case, repo, body) => {
    mocks.repo = repo; mocks.ensure.mockResolvedValue({ ...ensured, repoName: "project" })
    expect((await post(body)).status).toBe(200)
    expect(mocks.push).not.toHaveBeenCalled()
  })
})
