import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Daytona, Sandbox } from "@daytonaio/sdk"

const mocks = vi.hoisted(() => ({ update: vi.fn(), updateMany: vi.fn(), find: vi.fn(), create: vi.fn(), verifyStorage: vi.fn() }))
vi.mock("@/lib/db/prisma", () => ({ prisma: { chat: { update: mocks.update, updateMany: mocks.updateMany, findUnique: mocks.find } } }))
vi.mock("@background-agents/sandbox-secrets", () => ({ createSandbox: mocks.create }))
vi.mock("@background-agents/sandbox-image", () => ({ TOKSCALE_VERSION: "test", getActiveSnapshotName: async () => "snapshot" }))
vi.mock("./sandbox-storage", () => ({ verifySandboxStorage: mocks.verifyStorage }))
import { ensureSandboxRunning, ensureSandboxStarted, createSandboxForChat } from "./sandbox"

const chat = { id: "chat", repo: "__new__", baseBranch: "main", branch: "agent/existing", sandboxId: "existing" }
beforeEach(() => {
  vi.clearAllMocks()
  mocks.find.mockResolvedValue({ ...chat, userId: "user", status: "ready", queueDispatchId: null, sessionId: "saved" })
  mocks.updateMany.mockResolvedValue({ count: 1 })
})

describe("existing sandbox reuse", () => {
  it.each([true, null, undefined])("requires consent before recovering an errored sandbox with recoverability %s", async (recoverable) => {
    const sandbox = { state: "error", recoverable, recover: vi.fn(), start: vi.fn() }
    await expect(ensureSandboxStarted(sandbox as unknown as Sandbox)).rejects.toThrow("Sandbox is in an error state")
    expect(sandbox.recover).not.toHaveBeenCalled()
    expect(sandbox.start).not.toHaveBeenCalled()
  })
  it.each(["stopped", "archived"])("starts a %s sandbox without invoking recovery", async (state) => {
    const sandbox = { state, recoverable: false, start: vi.fn(), recover: vi.fn() }
    await ensureSandboxStarted(sandbox as unknown as Sandbox, 120, { installTools: false })
    expect(sandbox.start).toHaveBeenCalledWith(120)
    expect(sandbox.recover).not.toHaveBeenCalled()
  })
  it("shares the startup deadline with recovery", async () => {
    let now = 1000
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now)
    const sandbox = {
      state: "stopped", recoverable: true,
      start: vi.fn(async () => { now += 90_000; throw new Error("Start failed") }),
      refreshData: vi.fn(async () => { sandbox.state = "error" }),
      recover: vi.fn(async () => { sandbox.state = "started" }),
    }
    try {
      await ensureSandboxStarted(sandbox as unknown as Sandbox, 120, { installTools: false, allowRecover: true })
      expect(sandbox.start).toHaveBeenCalledWith(120)
      expect(sandbox.recover).toHaveBeenCalledWith(30)
    } finally { clock.mockRestore() }
  })
  it("attempts recovery only once when recovery fails after a failed start", async () => {
    const error = new Error("Recovery failed")
    const sandbox = {
      state: "stopped", recoverable: false,
      start: vi.fn().mockRejectedValue(new Error("Start failed")),
      refreshData: vi.fn(async () => { sandbox.state = "error"; sandbox.recoverable = true }),
      recover: vi.fn().mockRejectedValue(error),
    }
    await expect(ensureSandboxStarted(sandbox as unknown as Sandbox, 120, { allowRecover: true })).rejects.toBe(error)
    expect(sandbox.start).toHaveBeenCalledOnce()
    expect(sandbox.recover).toHaveBeenCalledOnce()
  })

  it("does not install tools during an explicit recovery action", async () => {
    const executeCommand = vi.fn()
    const sandbox = {
      state: "error", recoverable: true,
      recover: vi.fn(async () => { sandbox.state = "started" }),
      process: { executeCommand },
    }
    await ensureSandboxStarted(sandbox as unknown as Sandbox, 30, { installTools: false, allowRecover: true })
    expect(sandbox.recover).toHaveBeenCalledWith(30)
    expect(executeCommand).not.toHaveBeenCalled()
  })

  it("requires consent when an ordinary start transitions into an error state", async () => {
    const startError = new Error("Start failed")
    const sandbox = {
      id: "recover-in-one-retry", state: "stopped", recoverable: false,
      start: vi.fn().mockRejectedValue(startError),
      refreshData: vi.fn(async () => { sandbox.state = "error"; sandbox.recoverable = true }),
      recover: vi.fn(async () => { sandbox.state = "started" }),
      process: { executeCommand: vi.fn(async () => ({ exitCode: 0 })) },
    }
    const daytona = { get: vi.fn().mockResolvedValue(sandbox) } as unknown as Daytona
    await expect(ensureSandboxRunning({ daytona, chat, userId: "user", githubToken: null })).rejects.toThrow("Sandbox is in an error state")
    expect(sandbox.start).toHaveBeenCalledOnce()
    expect(sandbox.recover).not.toHaveBeenCalled()
    expect(mocks.verifyStorage).not.toHaveBeenCalled()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it("preserves the original start error if state cannot be refreshed", async () => {
    const error = new Error("Start failed")
    const sandbox = {
      state: "stopped", start: vi.fn().mockRejectedValue(error),
      refreshData: vi.fn().mockRejectedValue(new Error("Network unavailable")),
      recover: vi.fn(),
    } as unknown as Sandbox
    await expect(ensureSandboxStarted(sandbox)).rejects.toBe(error)
    expect(sandbox.recover).not.toHaveBeenCalled()
  })

  it("allows non-send reuse even when storage is too low for an agent", async () => {
    const sandbox = { id: "low-storage", state: "started", process: { executeCommand: async () => ({ exitCode: 0 }) } }
    const daytona = { get: vi.fn().mockResolvedValue(sandbox) } as unknown as Daytona
    expect(await ensureSandboxRunning({ daytona, chat, userId: "user", githubToken: null })).toMatchObject({ sandboxId: "existing" })
    expect(mocks.verifyStorage).not.toHaveBeenCalled()
  })
  it.each([undefined, null])("tries recovery when Daytona has not reported recoverability: %s", async (recoverable) => {
    const sandbox = { state: "error", recoverable, recover: vi.fn(async () => { sandbox.state = "started" }) }
    await ensureSandboxStarted(sandbox as unknown as Sandbox, 120, { installTools: false, allowRecover: true })
    expect(sandbox.recover).toHaveBeenCalledOnce()
  })
  it("deletes newly allocated compute if setup throws before returning a handle", async () => {
    const failure = new Error("Clone failed")
    const remove = vi.fn()
    const sandbox = { id: "allocated", delete: remove, process: { executeCommand: vi.fn().mockRejectedValue(failure) } }
    mocks.create.mockResolvedValue(sandbox)
    const daytona = { get: vi.fn().mockResolvedValue(sandbox) } as unknown as Daytona
    await expect(createSandboxForChat({ daytona, repo: "__new__", baseBranch: "main", newBranch: "agent/new" })).rejects.toBe(failure)
    expect(remove).toHaveBeenCalledOnce()
  })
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
    expect(mocks.updateMany).toHaveBeenCalledWith(expect.objectContaining({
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

  it("preserves the sandbox and session while awaiting recovery consent", async () => {
    const sandbox = {
      id: "existing", state: "error", recoverable: true,
      recover: vi.fn(async () => { sandbox.state = "started" }),
      start: vi.fn(),
      process: { executeCommand: vi.fn(async () => ({ exitCode: 0 })) },
    }
    const daytona = { get: vi.fn().mockResolvedValue(sandbox) } as unknown as Daytona
    await expect(ensureSandboxRunning({ daytona, chat, userId: "user", githubToken: null })).rejects.toThrow("Sandbox is in an error state")
    expect(sandbox.recover).not.toHaveBeenCalled()
    expect(sandbox.start).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it("propagates a recovery failure without replacing the sandbox", async () => {
    const error = new Error("Recovery failed")
    const sandbox = { state: "error", recoverable: true, recover: vi.fn().mockRejectedValue(error) } as unknown as Sandbox
    await expect(ensureSandboxStarted(sandbox, 120, { allowRecover: true })).rejects.toBe(error)
  })
})
