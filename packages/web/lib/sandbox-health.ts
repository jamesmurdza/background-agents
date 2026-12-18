import type { Sandbox } from "@daytonaio/sdk"
import { sandboxErrorDetails, type SandboxFailureCode } from "@/lib/sandbox-error"
import { hasExhaustedInodes, readSandboxStorage } from "./sandbox-storage"

export const MISSING_SANDBOX_FAILURE = {
  kind: "unavailable" as const,
  code: "SANDBOX_NOT_FOUND" as const,
  reason: "The sandbox no longer exists. Its last saved output has been kept. Try again to create a new sandbox.",
}

export interface SandboxFailure {
  kind: "unavailable" | "disk-full"
  code?: SandboxFailureCode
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
        code: sandbox.state === "error"
          ? sandbox.recoverable === false ? "SANDBOX_UNRECOVERABLE" : "SANDBOX_RECOVERY_REQUIRED"
          : "SANDBOX_UNAVAILABLE",
        reason: [
          "The sandbox is no longer running. Its last saved output has been kept.",
          sandbox.errorReason,
          "Try again to recover it. An admin can check Sandbox resources.",
        ].filter(Boolean).join(" "),
      }
    }
    if (sandbox.state !== "started") return null
    const capacity = await readSandboxStorage(sandbox)
    const full = capacity.filesystems.some((fs) => fs.availableBytes === 0 || hasExhaustedInodes(fs))
    return full ? {
      kind: "disk-full",
      code: "SANDBOX_STORAGE_LOW",
      reason: "Sandbox disk is full. The agent was stopped to preserve its files and conversation. Free space in the terminal or ask an admin to increase disk space in Sandbox resources, then try again.",
    } : null
  } catch (error) {
    // A failed health probe cannot establish that the sandbox is broken.
    // Preserve the execution and let the existing transient retry path run.
    console.warn(`[sandbox-health] Could not inspect sandbox ${sandbox.id}:`, sandboxErrorDetails(error))
    return null
  }
}
