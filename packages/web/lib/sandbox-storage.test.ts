import { describe, expect, it, vi } from "vitest"
import type { Sandbox } from "@daytonaio/sdk"
import { readSandboxStorage, verifySandboxStorage } from "./sandbox-storage"

function sandboxWithCapacity(availableBlocks: number, availableInodes = 1000) {
  return {
    id: "sandbox",
    process: { executeCommand: vi.fn(async (command: string) => ({
      exitCode: 0,
      result: command.includes("-Pi")
        ? `Filesystem Inodes IUsed IFree IUse% Mounted on\n/dev/root 2000 1000 ${availableInodes} 50% /\n/dev/tmp 2000 1000 ${availableInodes} 50% /tmp\n`
        : `Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/root 5242880 1000 ${availableBlocks} 90% /\n/dev/tmp 5242880 1000 ${availableBlocks} 90% /tmp\n`,
    })) },
  } as unknown as Sandbox
}

describe("sandbox capacity before launching an agent", () => {
  it("reports actual capacity without writing to the sandbox", async () => {
    const sandbox = sandboxWithCapacity(204800)
    expect(await verifySandboxStorage(sandbox)).toMatchObject({
      filesystems: [
        { path: "/home/daytona", totalBytes: 5368709120, availableBytes: 209715200, availableInodes: 1000 },
        { path: "/tmp", totalBytes: 5368709120, availableBytes: 209715200, availableInodes: 1000 },
      ],
    })
    expect(sandbox.process.executeCommand).toHaveBeenCalledTimes(2)
  })
  it.each([[0, 1000], [102399, 1000], [204800, 0]])("blocks insufficient space or exhausted inodes (%s blocks, %s inodes)", async (blocks, inodes) => {
    await expect(verifySandboxStorage(sandboxWithCapacity(blocks, inodes))).rejects.toThrow("too little free disk space")
  })
  it("accepts the minimum headroom", async () => {
    await expect(verifySandboxStorage(sandboxWithCapacity(102400))).resolves.toBeDefined()
  })
  it("refuses to guess capacity from malformed output", async () => {
    vi.spyOn(console, "warn").mockImplementationOnce(() => {})
    const sandbox = { process: { executeCommand: async () => ({ exitCode: 0, result: "unknown" }) } } as unknown as Sandbox
    await expect(readSandboxStorage(sandbox)).rejects.toThrow("Could not verify sandbox disk capacity")
  })
})
