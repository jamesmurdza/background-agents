import { describe, expect, it, vi } from "vitest"
import type { Sandbox } from "@daytonaio/sdk"
import { inspectSandboxFailure } from "./sandbox-health"

describe("sandbox health after failed output reads", () => {
  it.each(["error", "stopped", "archived", "destroyed"])("recognizes confirmed %s state without running commands", async (state) => {
    const executeCommand = vi.fn()
    const sandbox = { state, refreshData: async () => {}, process: { executeCommand } } as unknown as Sandbox
    expect(await inspectSandboxFailure(sandbox)).toMatchObject({ kind: "unavailable" })
    expect(executeCommand).not.toHaveBeenCalled()
  })
  it.each([0, 1024])("uses available blocks or inodes to confirm disk exhaustion (%s available)", async (available) => {
    const sandbox = {
      state: "started", refreshData: async () => {},
      process: { executeCommand: async () => ({ exitCode: 0, result: `Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/root 5000000 4998976 ${available} 100% /\n` }) },
    } as unknown as Sandbox
    expect((await inspectSandboxFailure(sandbox))?.kind).toBe(available === 0 ? "disk-full" : undefined)
  })
  it("keeps unknown health failures transient", async () => {
    vi.spyOn(console, "warn").mockImplementationOnce(() => {})
    const sandbox = { refreshData: async () => { throw new Error("Network unavailable") } } as unknown as Sandbox
    expect(await inspectSandboxFailure(sandbox)).toBeNull()
  })
})
