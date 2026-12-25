import type { Daytona, Sandbox } from "@daytonaio/sdk"
import { sandboxErrorDetails } from "@/lib/sandbox-error"
import { prisma } from "@/lib/db/prisma"
import { cancelBackgroundAgent, type AgentSnapshot } from "@/lib/agent-session"
import { persistAgentSnapshot } from "@/app/api/agent/stream/_lib/persist-snapshot"
import { abandonFinalization, claimTurnFinalization, releaseTurn, type ActiveTurn } from "./turn-ownership"
import { releaseTurnSecrets } from "./turn-secrets"
import { recordTurnFailure } from "./turn-failure"
import { meterAssistantTurn } from "./token-metering"
import { stripNullBytes } from "@/lib/db/pg-sanitize"
import type { SandboxFailure } from "@/lib/sandbox-health"
import { PATHS } from "@/lib/constants"
import { notifyTurnCompletion } from "./turn-completion-notifier"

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
  const code = failure.code ?? (failure.kind === "disk-full" ? "SANDBOX_STORAGE_LOW" : "SANDBOX_UNAVAILABLE")
  const claimId = params.claimId ?? await claimTurnFinalization(turn)
  if (!claimId) return false
  let released = false
  try {
    if (!await recordTurnFailure(turn, claimId, failure.reason, false, code)) return false
    if (snapshot && (snapshot.content || snapshot.toolCalls.length || snapshot.contentBlocks.length)) {
      if (!(await persistAgentSnapshot({ prisma, turn, snapshot, finalizationClaimId: claimId })).persisted) return false
    }
    const chat = await prisma.chat.findUniqueOrThrow({
      where: { id: turn.chatId }, select: { userId: true, agent: true, sessionId: true, displayName: true },
    })
    const message = await prisma.message.findUnique({ where: { id: turn.assistantMessageId }, select: { metadata: true } })
    const meter = async () => {
      if (!sandbox) return
      try {
        await meterAssistantTurn(sandbox, {
          userId: chat.userId, chatId: turn.chatId, agent: chat.agent,
          messageId: turn.assistantMessageId, messageMetadata: message?.metadata,
          sessionId: snapshot?.sessionId || chat.sessionId,
        })
      } catch (error) {
        // Billing is best effort when toolbox access is broken; it must not
        // strand the turn. Cursors make retries safe from double charging.
        console.warn("[sandbox-failure] Could not meter failed turn:", sandboxErrorDetails(error))
      }
    }
    if (sandbox) {
      await sandbox.refreshData()
      if (sandbox.state === "started") await meter()
      if (!["error", "stopped", "archived", "destroyed"].includes(sandbox.state ?? "")) {
        let agentStopped = false
        if (sandbox.state === "started") {
          try {
            await cancelBackgroundAgent(sandbox, turn.backgroundSessionId, { repoPath: `${PATHS.SANDBOX_HOME}/project` }, true, false)
            agentStopped = true
          } catch (error) {
            // No reliable process handle or toolbox: stop via the control plane
            // rather than releasing a turn whose agent might still be running.
            console.warn("[sandbox-failure] Scoped cancellation failed; stopping sandbox:", sandboxErrorDetails(error))
          }
        }
        if (agentStopped) await meter() // Capture final tokens produced during termination.
        else await sandbox.stop(30)
      }
    }
    // Empty mounts are a control-plane update, so they work without a
    // writable toolbox and never restart the sandbox.
    if (sandbox) await releaseTurnSecrets(daytona, sandbox)
    if (!await recordTurnFailure(turn, claimId, failure.reason, true, code)) return false
    // Save before release: a quick retry must not precede this error notice.
    await prisma.message.upsert({
      where: { id: `${turn.assistantMessageId}:error` },
      create: {
        id: `${turn.assistantMessageId}:error`, chatId: turn.chatId,
        role: "assistant", content: `Agent stopped: ${stripNullBytes(failure.reason)}`,
        timestamp: BigInt(Date.now()), isError: true,
      },
      update: {},
    })
    released = await releaseTurn(turn, claimId, "error", snapshot?.sessionId, { pauseQueue: true })
    // "Agent failed" push, only once this call has released the turn — the
    // same rule as the stream route and cron finalizers, so each turn sends
    // at most one. Never throws.
    if (released) {
      await notifyTurnCompletion({
        userId: chat.userId,
        chatId: turn.chatId,
        chatName: chat.displayName ?? undefined,
        status: "error",
      })
    }
    return released
  } finally {
    if (!released) await abandonFinalization(turn, claimId)
  }
}
