import { sandboxErrorDetails } from "@/lib/sandbox-error"
import { inspectSandboxFailure, MISSING_SANDBOX_FAILURE } from "@/lib/sandbox-health"
import { Daytona } from "@daytonaio/sdk"

import { getSandboxOrExpired } from "@/lib/sandbox-lifecycle"
import { PATHS } from "@/lib/constants"
import {
  snapshotBackgroundAgent,
  cancelBackgroundAgent,
  type AgentSnapshot,
} from "@/lib/agent-session"

// =============================================================================
// Shared monitor logic — used by both interactive chats and scheduled runs.
// =============================================================================

/**
 * Snapshot a running background agent and dispatch to the appropriate handler
 * when it reaches a terminal state. Keeps the sandbox alive via refreshActivity.
 * Swallows errors (logged) so a single failing sandbox doesn't break the cron.
 *
 * Returns the snapshot it took, so a caller that wants to act on a run that is
 * still going — the credit guard does — can reuse it instead of paying for a
 * second read. Undefined when the session could not be read at all, and for a
 * transient read failure, both of which mean "no usable state this tick".
 */
export async function monitorAgent(
  sandboxId: string,
  backgroundSessionId: string,
  daytona: Daytona,
  handlers: {
    /** Interactive callers must not release a process whose stop failed. */
    strictCancellation?: boolean
    /** A finalizer may need to save its failure decision before cancellation. */
    cancelOnError?: boolean
    onComplete: (snapshot: AgentSnapshot) => Promise<void>
    /**
     * `snapshot` carries the agent CLI's own session id, which is the id
     * tokscale reports usage under — NOT the Daytona backgroundSessionId this
     * function is called with. A failure handler that wants to bill the dying
     * turn needs the former, and this is the only place it is known.
     */
    onError: (
      error: string,
      errorKind: AgentSnapshot["errorKind"],
      snapshot: AgentSnapshot
    ) => Promise<void>
  }
): Promise<AgentSnapshot | undefined> {
  try {
    const sandbox = await getSandboxOrExpired(daytona, sandboxId)
    if (sandbox instanceof Response) {
      const failure = MISSING_SANDBOX_FAILURE
      const snapshot: AgentSnapshot = {
        status: "error", content: "", toolCalls: [], contentBlocks: [],
        error: failure.reason, sandboxFailure: failure,
      }
      await handlers.onError(failure.reason, undefined, snapshot)
      return snapshot
    }
    try {
      await sandbox.refreshActivity() // Keep alive
    } catch (error) {
      // A failed keepalive must not prevent diagnosing an unhealthy sandbox.
      console.warn(`[agent-lifecycle] Keepalive failed for sandbox ${sandboxId}:`, sandboxErrorDetails(error))
    }

    const snapshot = await snapshotBackgroundAgent(sandbox, backgroundSessionId, {
      repoPath: `${PATHS.SANDBOX_HOME}/project`,
    })

    if (snapshot.transientReadFailure) {
      // Reading the session failed transiently (network blip, brief file-read
      // race) — this is not evidence the agent errored, just that we
      // couldn't read its state this tick. Don't cancel a possibly-healthy
      // agent or record a spurious failure; just check again next cycle.
      return undefined
    }

    if (snapshot.status === "completed") {
      await handlers.onComplete(snapshot)
    } else if (snapshot.status === "error") {
      // The turn errored, but its process may still be alive — e.g. OpenCode
      // retrying a rate/usage-limited model call with unbounded backoff. Reap
      // it so it doesn't keep running after we've recorded the failure.
      // Best-effort and idempotent: a no-op when the process already exited.
      if (!snapshot.sandboxFailure && handlers.cancelOnError !== false) await cancelBackgroundAgent(sandbox, backgroundSessionId, {
        repoPath: `${PATHS.SANDBOX_HOME}/project`,
      }, handlers.strictCancellation)
      await handlers.onError(
        snapshot.error ?? "Unknown error",
        snapshot.errorKind,
        snapshot
      )
    }
    // else still running, check again next cycle
    return snapshot
  } catch (err) {
    console.error(`[agent-lifecycle] Monitor error:`, err)
    return undefined
  }
}

/**
 * Forcibly cancel a running background agent (used on hard-timeout).
 *
 * Returns the agent CLI's session id, read before the cancel while the session
 * is still answering, so the caller can bill the turn it just killed. A timed
 * out run has usually spent more than any other kind of failure, so losing this
 * id is expensive. Undefined when the snapshot could not be read.
 */
export async function stopAgent(
  sandboxId: string,
  backgroundSessionId: string,
  daytona: Daytona
): Promise<string | undefined> {
  try {
    const sandbox = await daytona.get(sandboxId)
    const options = { repoPath: `${PATHS.SANDBOX_HOME}/project` }
    // Read first, cancel second: the id is what makes the usage billable, and
    // a cancelled session may no longer report it.
    let agentSessionId: string | undefined
    try {
      agentSessionId = (await snapshotBackgroundAgent(sandbox, backgroundSessionId, options))
        .sessionId
    } catch (err) {
      console.error(`[agent-lifecycle] Could not read session id before stop:`, err)
    }
    await cancelBackgroundAgent(sandbox, backgroundSessionId, options)
    return agentSessionId
  } catch (err) {
    console.error(`[agent-lifecycle] Failed to stop agent:`, err)
    return undefined
  }
}

/** Interactive recovery must retain its execution until cancellation and the
 * last readable output are confirmed. Scheduled callers keep their separate
 * best-effort teardown contract above. */
export async function stopInteractiveAgent(
  sandboxId: string,
  backgroundSessionId: string,
  daytona: Daytona,
  beforeCancel?: () => Promise<void>,
  onlyIfStartupPending = false,
): Promise<{ snapshot: AgentSnapshot; cancelled: boolean }> {
  const sandbox = await getSandboxOrExpired(daytona, sandboxId)
  if (sandbox instanceof Response) return {
    snapshot: { status: "error", content: "", toolCalls: [], contentBlocks: [], error: MISSING_SANDBOX_FAILURE.reason, sandboxFailure: MISSING_SANDBOX_FAILURE }, cancelled: false,
  }
  const options = { repoPath: `${PATHS.SANDBOX_HOME}/project` }
  const before = await snapshotBackgroundAgent(sandbox, backgroundSessionId, options)
  if (before.transientReadFailure) throw new Error("Cannot read agent output before cancellation")
  if (before.status !== "running") return { snapshot: before, cancelled: false }
  if (onlyIfStartupPending && !before.startupPending) return { snapshot: before, cancelled: false }
  await beforeCancel?.()
  try {
    await cancelBackgroundAgent(sandbox, backgroundSessionId, options, true)
    const after = await snapshotBackgroundAgent(sandbox, backgroundSessionId, options)
    if (after.transientReadFailure || after.status === "running") throw new Error("Cannot confirm stopped agent output")
    return { snapshot: after, cancelled: true }
  } catch (error) {
    const failure = await inspectSandboxFailure(sandbox)
    if (!failure) throw error
    // Return evidence to stopInteractiveChat, which already owns the turn's
    // finalization claim and can meter, stop via control plane, and release it.
    return { snapshot: { ...before, status: "error", transientReadFailure: false, error: failure.reason, sandboxFailure: failure }, cancelled: false }
  }
}
