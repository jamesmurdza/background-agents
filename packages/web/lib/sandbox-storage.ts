import type { Sandbox } from "@daytonaio/sdk"

export const MIN_AGENT_FREE_BYTES = 100 * 1024 * 1024

export interface SandboxFilesystemCapacity {
  path: string
  totalBytes: number
  availableBytes: number
  availableInodes: number
}

export interface SandboxStorageCapacity {
  filesystems: SandboxFilesystemCapacity[]
}

export class SandboxStorageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "SandboxStorageError"
  }
}

function parseDf(output: string): Array<{ total: number; available: number }> {
  const rows = output.trim().split("\n").slice(1).filter((line) => line.trim())
  if (rows.length !== 2) throw new Error("Incomplete filesystem statistics")
  return rows.map((row) => {
    const columns = row.trim().split(/\s+/)
    const total = Number(columns[1])
    const available = Number(columns[3])
    if (columns.length < 6 || !/^\d+$/.test(columns[1]) || !/^\d+$/.test(columns[3]) ||
        !Number.isSafeInteger(total) || total <= 0 ||
        !Number.isSafeInteger(available) || available < 0 || available > total) {
      throw new Error("Invalid filesystem statistics")
    }
    return { total, available }
  })
}

/** Read-only capacity check for both the workspace and agent session storage. */
export async function readSandboxStorage(sandbox: Sandbox): Promise<SandboxStorageCapacity> {
  try {
    const blocks = await sandbox.process.executeCommand("df -Pk /home/daytona /tmp", undefined, undefined, 10)
    const inodes = await sandbox.process.executeCommand("df -Pi /home/daytona /tmp", undefined, undefined, 10)
    if (blocks.exitCode !== 0 || inodes.exitCode !== 0) throw new Error("Filesystem statistics unavailable")
    const sizes = parseDf(blocks.result)
    const files = parseDf(inodes.result)
    return {
      filesystems: ["/home/daytona", "/tmp"].map((path, index) => ({
        path, totalBytes: sizes[index].total * 1024,
        availableBytes: sizes[index].available * 1024, availableInodes: files[index].available,
      })),
    }
  } catch (error) {
    // Command output can contain sandbox data; expose only the actionable explanation.
    console.warn(`[sandbox-storage] Could not read capacity for sandbox ${sandbox.id}:`, error instanceof Error ? error.name : "Unknown error")
    throw new SandboxStorageError("Could not verify sandbox disk capacity. Try Free disk space again or ask an admin to check Sandbox resources.")
  }
}

export function hasAgentStorageCapacity(capacity: SandboxStorageCapacity): boolean {
  return capacity.filesystems.length === 2 &&
    capacity.filesystems.every((fs) => fs.availableBytes >= MIN_AGENT_FREE_BYTES && fs.availableInodes > 0)
}

/** Gate sends rather than terminal access, so users can still free space manually. */
export async function verifySandboxStorage(sandbox: Sandbox): Promise<SandboxStorageCapacity> {
  const capacity = await readSandboxStorage(sandbox)
  if (!hasAgentStorageCapacity(capacity)) {
    throw new SandboxStorageError("Sandbox has too little free disk space. Free disk space or ask an admin to increase storage, then retry. Starting an agent requires at least 100 MiB free and available inodes.")
  }
  return capacity
}
