import type { Daytona, Sandbox } from "@daytonaio/sdk"
import { prisma } from "@/lib/db/prisma"
import type { AgentSnapshot } from "@/lib/agent-session"
import { persistAgentSnapshot } from "@/app/api/agent/stream/_lib/persist-snapshot"
import { abandonFinalization, claimTurnFinalization, releaseTurn, type ActiveTurn } from "./turn-ownership"
import { releaseTurnSecrets } from "./turn-secrets"
import { recordTurnFailure } from "./turn-failure"
import type { SandboxFailure } from "@/lib/sandbox-health"

/** Close a confirmed sandbox failure without requiring writable session files.
 * Empty output fallbacks never replace replies saved by another observer.
 * A missing sandbox is passed only after a control-plane lookup returned 404. */
export async function finalizeSandboxFailure(params: {
  daytona: Daytona
  turn: ActiveTurn
  sandbox?: Sandbox
  failure: SandboxFailure
  snapshot?: AgentSnapshot | null
  claimId?: string
}): Promise<boolean> {
  const { daytona, turn, sandbox, failure, snapshot } = params
  const claimId = params.claimId ?? await claimTurnFinalization(turn)
  if (!claimId) return false
  let released = false
  try {
    if (!await recordTurnFailure(turn, claimId, failure.reason, false)) return false
    if (snapshot && (snapshot.content || snapshot.toolCalls.length || snapshot.contentBlocks.length)) {
      if (!(await persistAgentSnapshot({ prisma, turn, snapshot, finalizationClaimId: claimId })).persisted) return false
    }
    if (sandbox) {
      // Recheck under the exclusive turn claim before affecting its processes.
      await sandbox.refreshData()
      if (!["error", "stopped", "archived", "destroyed"].includes(sandbox.state ?? "")) {
        // Use the control plane when the toolbox cannot write a cancel marker.
        // Stop preserves the filesystem; never delete/recreate a full sandbox.
        await sandbox.stop(30)
      }
    }
    // Empty mounts are a control-plane update, so they work without a
    // writable toolbox and never restart the sandbox.
    if (sandbox) await releaseTurnSecrets(daytona, sandbox)
    if (!await recordTurnFailure(turn, claimId, failure.reason, true)) return false
    released = await releaseTurn(turn, claimId, "error", snapshot?.sessionId, { pauseQueue: true })
    return released
  } finally {
    if (!released) await abandonFinalization(turn, claimId)
  }
}
