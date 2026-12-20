import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Daytona } from "@daytonaio/sdk"
import type { ChatRecord } from "./types"
const mocks = vi.hoisted(() => ({ ensure: vi.fn(), verify: vi.fn(), update: vi.fn() }))
vi.mock("@/lib/sandbox", () => ({ ensureSandboxRunning: mocks.ensure }))
vi.mock("@/lib/sandbox-storage", () => ({ verifySandboxStorage: mocks.verify }))
vi.mock("@/lib/sandbox-resources", () => ({ sanitizeInitialResources: async () => undefined }))
vi.mock("@/lib/db/prisma", () => ({ prisma: { chat: { update: mocks.update } } }))
import { ensureSandboxForChat } from "./ensure-sandbox"
const sandbox = { id: "sandbox" }
const fixture = (): Parameters<typeof ensureSandboxForChat>[0] => ({ daytona: {} as Daytona,
  chat: { repo: "__new__", baseBranch: "main", sessionId: "saved" } as ChatRecord,
  chatId: "chat", payload: { message: "Hello", agent: "eliza", model: "test", userMessageId: "user", assistantMessageId: "reply" }, githubToken: null, userId: "owner",
  state: { sandboxId: "existing", branch: "agent/work", previewUrlPattern: null, createdSandbox: false } })
beforeEach(() => { vi.resetAllMocks(); mocks.ensure.mockResolvedValue({ sandbox, sandboxId: "existing", branch: "agent/work", createdSandbox: false }) })
describe("send-only sandbox capacity gate", () => {
  it("adopts another creator's sandbox and current native session without claiming its allocation", async () => {
    mocks.ensure.mockResolvedValueOnce({ sandbox, sandboxId: "other-creator", branch: "agent/shared", createdSandbox: false, resolvedSessionId: "current-native" })
    const params = fixture()
    expect(await ensureSandboxForChat(params)).toMatchObject({ sandboxId: "other-creator", createdSandbox: false })
    expect(params.state).toMatchObject({ sandboxId: "other-creator", branch: "agent/shared", createdSandbox: false })
    expect(params.chat.sessionId).toBe("current-native")
    expect(mocks.update).not.toHaveBeenCalled()
  })
  it.each([true, false])("propagates branch restoration outcome %s and clears the old session on creation", async (branchRestored) => {
    mocks.ensure.mockResolvedValueOnce({ sandbox, sandboxId: "restored", branch: "agent/restored", previewUrlPattern: "https://preview.test", createdSandbox: true, branchRestored })
    const params = fixture()
    params.chat.repo = "owner/repo"
    params.githubToken = "test-only"
    const result = await ensureSandboxForChat(params)
    expect(result).toMatchObject({ sandboxId: "restored", branch: "agent/restored", previewUrlPattern: "https://preview.test", branchRestored, createdSandbox: true })
    expect(params.state).toEqual({ sandboxId: "restored", branch: "agent/restored", previewUrlPattern: "https://preview.test", createdSandbox: true })
    expect(params.chat.sessionId).toBeNull()
    expect(mocks.ensure).toHaveBeenCalledWith(expect.objectContaining({ chat: expect.objectContaining({ branch: "agent/work", repo: "owner/repo" }), githubToken: "test-only" }))
    expect(mocks.update).toHaveBeenCalledWith({ where: { id: "chat" }, data: { status: "creating" } })
  })
  it("creates a local chat without GitHub credentials or a prior branch", async () => {
    const params = fixture()
    params.state.sandboxId = null
    params.state.branch = null
    params.payload.newBranch = "agent/local"
    mocks.ensure.mockResolvedValueOnce({ sandbox, sandboxId: "local", branch: "agent/local", createdSandbox: true })
    expect(await ensureSandboxForChat(params)).toMatchObject({ sandboxId: "local", branch: "agent/local", previewUrlPattern: null, createdSandbox: true, branchRestored: undefined })
    expect(mocks.ensure).toHaveBeenCalledWith(expect.objectContaining({ githubToken: null, newBranchHint: "agent/local", chat: expect.objectContaining({ repo: "__new__", sandboxId: null, branch: null }) }))
    expect(params.chat.sessionId).toBeNull()
    expect(params.state).toMatchObject({ sandboxId: "local", branch: "agent/local", createdSandbox: true })
  })
  it("checks capacity on every send, including a warm retry", async () => {
    await ensureSandboxForChat(fixture())
    await ensureSandboxForChat(fixture())
    expect(mocks.verify).toHaveBeenCalledTimes(2)
    expect(mocks.verify).toHaveBeenCalledWith(sandbox, { allowUnknownCapacity: true })
    expect(mocks.update).not.toHaveBeenCalled()
    const params = fixture()
    await ensureSandboxForChat(params)
    expect(params.chat.sessionId).toBe("saved")
    expect(params.state.createdSandbox).toBe(false)
  })
  it("rejects a send with low capacity without discarding the existing sandbox", async () => {
    mocks.verify.mockRejectedValueOnce(new Error("Too little storage"))
    const params = fixture()
    await expect(ensureSandboxForChat(params)).rejects.toThrow("Too little storage")
    expect(params.state.sandboxId).toBe("existing")
    expect(params.state.createdSandbox).toBe(false)
  })
  it("retains creation bookkeeping before a capacity failure so the caller can clean up", async () => {
    mocks.ensure.mockResolvedValue({ sandbox, sandboxId: "new", branch: "agent/work", createdSandbox: true })
    mocks.verify.mockRejectedValueOnce(new Error("Too little storage"))
    const params = fixture()
    await expect(ensureSandboxForChat(params)).rejects.toThrow("Too little storage")
    expect(params.state).toMatchObject({ sandboxId: "new", createdSandbox: true })
    expect(mocks.update).toHaveBeenCalledWith({ where: { id: "chat" }, data: { status: "creating" } })
  })
  it("returns the exact 410 response when a remote repository cannot be recreated without authentication", async () => {
    mocks.ensure.mockResolvedValue(null)
    const params = fixture()
    params.chat.repo = "owner/repo"
    params.state.sandboxId = null
    const response = await ensureSandboxForChat(params)
    expect(response).toBeInstanceOf(Response)
    if (!(response instanceof Response)) throw new Error("Expected a response")
    expect(response.status).toBe(410)
    expect(await response.json()).toEqual({ error: "SANDBOX_NOT_FOUND", message: "Sandbox not found. GitHub re-authentication required to recreate." })
    expect(params.chat.sessionId).toBe("saved")
    expect(params.state.createdSandbox).toBe(false)
    expect(mocks.verify).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })
})
