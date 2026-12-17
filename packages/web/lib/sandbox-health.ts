import type { Sandbox } from "@daytonaio/sdk"

export interface SandboxFailure {
  kind: "unavailable" | "disk-full"
  reason: string
}

/** Control-plane state and filesystem statistics are evidence; a failed
 * command alone is not. Called only after an output read or an agent turn fails. */
export async function inspectSandboxFailure(sandbox: Sandbox): Promise<SandboxFailure | null> {
  try {
    await sandbox.refreshData()
    if (["error", "stopped", "archived", "destroyed"].includes(sandbox.state ?? "")) {
      return {
        kind: "unavailable",
        reason: [
          "The sandbox is no longer running. Its last saved output has been kept.",
          sandbox.errorReason,
          "Try again to recover it. An admin can check Sandbox resources.",
        ].filter(Boolean).join(" "),
      }
    }
    if (sandbox.state !== "started") return null
    const result = await sandbox.process.executeCommand("df -Pk /home/daytona /tmp; df -Pi /home/daytona /tmp", undefined, undefined, 10)
    if (result.exitCode !== 0) return null
    const full = result.result.split("\n").some((line) => {
      const columns = line.trim().split(/\s+/)
      return columns.length >= 6 && /^\d+$/.test(columns[3]) && Number(columns[3]) === 0
    })
    return full ? {
      kind: "disk-full",
      reason: "Sandbox disk is full. The agent was stopped to preserve its files and conversation. Free space in the terminal or ask an admin to increase disk space in Sandbox resources, then try again.",
    } : null
  } catch (error) {
    // A failed health probe cannot establish that the sandbox is broken.
    // Preserve the execution and let the existing transient retry path run.
    console.warn(`[sandbox-health] Could not inspect sandbox ${sandbox.id}:`, error instanceof Error ? error.name : "Unknown error")
    return null
  }
}
