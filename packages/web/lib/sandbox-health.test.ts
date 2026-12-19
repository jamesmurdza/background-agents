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
  it.each([
    { bytes: 0, totalInodes: 2000, freeInodes: 1000, full: true },
    { bytes: 1024, totalInodes: 2000, freeInodes: 0, full: true },
    { bytes: 1024, totalInodes: 0, freeInodes: 0, full: false },
    { bytes: 1024, totalInodes: 2000, freeInodes: 1000, full: false },
  ])("interprets bytes and meaningful inode limits: %j", async ({ bytes, totalInodes, freeInodes, full }) => {
    const sandbox = {
      state: "started", refreshData: async () => {},
      process: { executeCommand: async () => ({ exitCode: 0, result:
        `Filesystem Blocks Used Available Capacity Mounted on\n/root 5000000 0 ${bytes} 0% /\n/tmp 5000000 0 ${bytes} 0% /tmp\n\nSB-STORAGE-INODES\nFilesystem Inodes Used Available Capacity Mounted on\n/root ${totalInodes} 0 ${freeInodes} 0% /\n/tmp ${totalInodes} 0 ${freeInodes} 0% /tmp\n` }) },
    } as unknown as Sandbox
    expect((await inspectSandboxFailure(sandbox))?.kind).toBe(full ? "disk-full" : undefined)
  })
  it("keeps unknown health failures transient", async () => {
    vi.spyOn(console, "warn").mockImplementationOnce(() => {})
    const sandbox = { refreshData: async () => { throw new Error("Network unavailable") } } as unknown as Sandbox
    expect(await inspectSandboxFailure(sandbox)).toBeNull()
  })
})
