import type { Sandbox } from "@daytonaio/sdk"
import { SandboxOperationError, sandboxErrorDetails } from "@/lib/sandbox-error"

export const MIN_AGENT_FREE_BYTES = 100 * 1024 * 1024

export interface SandboxFilesystemCapacity {
  path: string
  totalBytes: number
  availableBytes: number
  totalInodes?: number
  availableInodes: number
}

export interface SandboxStorageCapacity {
  filesystems: SandboxFilesystemCapacity[]
}

export class SandboxStorageError extends SandboxOperationError {
  constructor(message: string, code: "SANDBOX_STORAGE_LOW" | "SANDBOX_STORAGE_UNKNOWN" = "SANDBOX_STORAGE_LOW") {
    super(message, code)
    this.name = "SandboxStorageError"
  }
}

function parseDf(output: string, inodeStats = false): Array<{ total: number; available: number }> {
  const rows = output.trim().split("\n").slice(1).filter((line) => line.trim())
  if (rows.length !== 2) throw new Error("Incomplete filesystem statistics")
  return rows.map((row) => {
    const columns = row.trim().split(/\s+/)
    if (inodeStats && columns.length >= 6 && columns[1] === "-" && columns[3] === "-") return { total: 0, available: 0 }
    const total = Number(columns[1])
    const available = Number(columns[3])
    if (columns.length < 6 || !/^\d+$/.test(columns[1]) || !/^\d+$/.test(columns[3]) ||
        !Number.isSafeInteger(total) || total < 0 || (!inodeStats && total === 0) ||
        !Number.isSafeInteger(available) || available < 0 || available > total) {
      throw new Error("Invalid filesystem statistics")
    }
    return { total, available }
  })
}

/** Read-only capacity check for both the workspace and agent session storage. */
export async function readSandboxStorage(sandbox: Sandbox): Promise<SandboxStorageCapacity> {
  try {
    const result = await sandbox.process.executeCommand(
      "LC_ALL=C df -Pk /home/daytona /tmp && printf '\\nSB-STORAGE-INODES\\n' && LC_ALL=C df -Pi /home/daytona /tmp",
      undefined, undefined, 10,
    )
    if (result.exitCode !== 0) throw new Error("Filesystem statistics unavailable")
    const sections = result.result.split("\nSB-STORAGE-INODES\n")
    if (sections.length !== 2) throw new Error("Incomplete filesystem statistics")
    const sizes = parseDf(sections[0])
    const files = parseDf(sections[1], true)
    return {
      filesystems: ["/home/daytona", "/tmp"].map((path, index) => ({
        path, totalBytes: sizes[index].total * 1024,
        availableBytes: sizes[index].available * 1024, totalInodes: files[index].total, availableInodes: files[index].available,
      })),
    }
  } catch (error) {
    // Command output can contain sandbox data; expose only the actionable explanation.
    console.warn(`[sandbox-storage] Could not read capacity for sandbox ${sandbox.id}:`, sandboxErrorDetails(error))
    throw new SandboxStorageError("Could not verify sandbox disk capacity. Check the sandbox in the terminal or ask an admin to check Sandbox resources.", "SANDBOX_STORAGE_UNKNOWN")
  }
}

/** Some filesystems report no fixed inode limit (total = 0). */
export function hasExhaustedInodes(fs: SandboxFilesystemCapacity): boolean {
  return (fs.totalInodes ?? 0) > 0 && fs.availableInodes === 0
}

export function hasAgentStorageCapacity(capacity: SandboxStorageCapacity): boolean {
  return capacity.filesystems.length === 2 &&
    capacity.filesystems.every((fs) => fs.availableBytes >= MIN_AGENT_FREE_BYTES && !hasExhaustedInodes(fs))
}

/** Gate confirmed low capacity. Explicit recovery still requires a verified reading. */
export async function verifySandboxStorage(
  sandbox: Sandbox,
  options: { allowUnknownCapacity?: boolean } = {},
): Promise<SandboxStorageCapacity | null> {
  let capacity: SandboxStorageCapacity
  try {
    capacity = await readSandboxStorage(sandbox)
  } catch (error) {
    // readSandboxStorage logs the failure. An unknown reading is not proof of
    // a full disk; sends retain the during-turn failure handling as a fallback.
    if (options.allowUnknownCapacity) return null
    throw error
  }
  if (!hasAgentStorageCapacity(capacity)) {
    throw new SandboxStorageError("Sandbox has too little free disk space. Free disk space or ask an admin to increase storage, then retry. Starting an agent requires at least 100 MiB free and available inodes.")
  }
  return capacity
}
