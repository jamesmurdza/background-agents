import { beforeEach, describe, expect, it, vi } from "vitest"
const mocks = vi.hoisted(() => ({ ensure: vi.fn(), verify: vi.fn(), update: vi.fn() }))
vi.mock("@/lib/sandbox", () => ({ ensureSandboxRunning: mocks.ensure }))
vi.mock("@/lib/sandbox-storage", () => ({ verifySandboxStorage: mocks.verify }))
vi.mock("@/lib/sandbox-resources", () => ({ sanitizeInitialResources: async () => undefined }))
vi.mock("@/lib/db/prisma", () => ({ prisma: { chat: { update: mocks.update } } }))
import { ensureSandboxForChat } from "./ensure-sandbox"
const sandbox = { id: "sandbox" }
const fixture = () => ({ daytona: {} as never, chat: { repo: "__new__", baseBranch: "main", sessionId: "saved" } as never,
  chatId: "chat", payload: {} as never, githubToken: null, userId: "owner",
  state: { sandboxId: "existing", branch: "agent/work", previewUrlPattern: null, createdSandbox: false } })
beforeEach(() => { vi.resetAllMocks(); mocks.ensure.mockResolvedValue({ sandbox, sandboxId: "existing", branch: "agent/work", createdSandbox: false }) })
describe("send-only sandbox capacity gate", () => {
  it("checks capacity on every send, including a warm retry", async () => {
    await ensureSandboxForChat(fixture())
    await ensureSandboxForChat(fixture())
    expect(mocks.verify).toHaveBeenCalledTimes(2)
    expect(mocks.verify).toHaveBeenCalledWith(sandbox, { allowUnknownCapacity: true })
    expect(mocks.update).not.toHaveBeenCalled()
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
  it("does not check an unavailable sandbox", async () => {
    mocks.ensure.mockResolvedValue(null)
    expect(await ensureSandboxForChat(fixture())).toBeInstanceOf(Response)
    expect(mocks.verify).not.toHaveBeenCalled()
  })
})
