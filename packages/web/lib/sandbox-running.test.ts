import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Daytona, Sandbox } from "@daytonaio/sdk"

const mocks = vi.hoisted(() => ({ update: vi.fn(), create: vi.fn() }))
vi.mock("@/lib/db/prisma", () => ({ prisma: { chat: { update: mocks.update } } }))
vi.mock("@background-agents/sandbox-secrets", () => ({ createSandbox: mocks.create }))
vi.mock("@background-agents/sandbox-image", () => ({ TOKSCALE_VERSION: "test", getActiveSnapshotName: async () => "snapshot" }))
import { ensureSandboxRunning, ensureSandboxStarted } from "./sandbox"

const chat = { id: "chat", repo: "__new__", baseBranch: "main", branch: "agent/existing", sandboxId: "existing" }
beforeEach(() => { vi.clearAllMocks() })

describe("existing sandbox reuse", () => {
  it("recreates only a confirmed missing sandbox and clears its stale session", async () => {
    const error = Object.assign(new Error("Not found"), { statusCode: 404 })
    const daytona = { get: vi.fn().mockRejectedValue(error) } as unknown as Daytona
    mocks.create.mockResolvedValue({
      id: "replacement",
      process: { executeCommand: async () => ({ exitCode: 0, result: "" }) },
      getPreviewLink: async () => ({ url: "https://4000.example.test" }),
    })
    const result = await ensureSandboxRunning({ daytona, chat, userId: "user", githubToken: null })
    expect(result).toMatchObject({ sandboxId: "replacement", createdSandbox: true })
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ sandboxId: "replacement", sessionId: null }),
    }))
  })

  it.each([401, 429, 500, 503])("preserves the sandbox and session when lookup returns %s", async (statusCode) => {
    const error = Object.assign(new Error("Lookup failed"), { statusCode })
    const daytona = { get: vi.fn().mockRejectedValue(error) } as unknown as Daytona
    await expect(ensureSandboxRunning({ daytona, chat, userId: "user", githubToken: null })).rejects.toBe(error)
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it("does not replace a sandbox when its start returns a 404", async () => {
    const error = Object.assign(new Error("Start failed"), { statusCode: 404 })
    const sandbox = { state: "stopped", start: vi.fn().mockRejectedValue(error) }
    const daytona = { get: vi.fn().mockResolvedValue(sandbox) } as unknown as Daytona
    await expect(ensureSandboxRunning({ daytona, chat, userId: "user", githubToken: null })).rejects.toBe(error)
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it("recovers a recoverable sandbox without clearing its session", async () => {
    const sandbox = {
      id: "existing", state: "error", recoverable: true,
      recover: vi.fn(async () => { sandbox.state = "started" }),
      start: vi.fn(),
      process: { executeCommand: vi.fn(async () => ({ exitCode: 0 })) },
    }
    const daytona = { get: vi.fn().mockResolvedValue(sandbox) } as unknown as Daytona
    const result = await ensureSandboxRunning({ daytona, chat, userId: "user", githubToken: null })
    expect(result).toMatchObject({ sandboxId: "existing", createdSandbox: false })
    expect(sandbox.recover).toHaveBeenCalledWith(120)
    expect(sandbox.start).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it("propagates a recovery failure without replacing the sandbox", async () => {
    const error = new Error("Recovery failed")
    const sandbox = { state: "error", recoverable: true, recover: vi.fn().mockRejectedValue(error) } as unknown as Sandbox
    await expect(ensureSandboxStarted(sandbox)).rejects.toBe(error)
  })
})
