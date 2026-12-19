import { createHash } from "node:crypto"
import { Daytona } from "@daytonaio/sdk"
import { inspectSandboxFailure, MISSING_SANDBOX_FAILURE } from "@/lib/sandbox-health"
import { finalizeSandboxFailure } from "@/lib/server/sandbox-failure"
import { getSandboxOrExpired } from "@/lib/sandbox-lifecycle"
import { PATHS } from "@/lib/constants"
import {
  cancelBackgroundAgent,
  finalizeTurn,
  formatAgentError,
  snapshotBackgroundAgent,
  type AgentSnapshot,
} from "@/lib/agent-session"
import { prisma } from "@/lib/db/prisma"
import { logLlmProviderError } from "@/lib/db/activity-log"
import { isAuthError, requireChatStreamAccess, serverConfigError } from "@/lib/db/api-helpers"
import { meterAssistantTurn } from "@/lib/server/token-metering"
import { releaseTurnSecrets } from "@/lib/server/turn-secrets"
import { autoPushChat, type PushInfo } from "@/lib/git/auto-push"
import { refreshUncommittedFilesWarning } from "@/lib/server/uncommitted-files-warning"
import { persistAgentSnapshot } from "./_lib/persist-snapshot"
import { abandonFinalization, claimTurnFinalization, releaseTurn, type ActiveTurn } from "@/lib/server/turn-ownership"
import { readTurnFailure, recordTurnFailure } from "@/lib/server/turn-failure"
import { notifyTurnCompletion } from "@/lib/server/turn-completion-notifier"

// maxDuration configures the timeout for this Vercel function. Allow longer
// streaming connections (5 minutes max).
export const maxDuration = 300
// While the agent is still running, close the stream ourselves this long after
// it opened; the client reconnects. If the platform kills the function at
// maxDuration in the middle of finalization (claim → release, usually a few
// seconds), the turn stays claimed and the chat is locked for minutes. Closing
// here means finalization only starts with at least 60 s left.
const STREAM_SELF_CLOSE_MS = (maxDuration - 60) * 1000

const BACKEND_POLL_INTERVAL = 500
const HEARTBEAT_INTERVAL = 15000
const DB_PERSIST_INTERVAL = 5000
// A snapshot read can fail transiently (sandbox/network blip, a brief race
// reading the output file — notably possible right as the agent process
// crashes). Retry silently for a few seconds before giving up, instead of
// immediately broadcasting/persisting the empty fallback snapshot as if the
// agent's output were actually gone.
const MAX_CONSECUTIVE_SNAPSHOT_FAILURES = 10

const jsonResponse = (status: number, body: object) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })

export async function GET(req: Request) {
  const streamStartedAt = Date.now()
  const url = new URL(req.url)
  const cursorParam = url.searchParams.get("cursor")
  const chatId = url.searchParams.get("chatId")
  const assistantMessageId = url.searchParams.get("assistantMessageId")

  const auth = await requireChatStreamAccess(chatId, assistantMessageId)
  if (isAuthError(auth)) return auth

  // IDOR fix: derive sandbox/session/preview from the *chat row* we just
  // authorized, NOT from query params. Previously the route used
  // url.searchParams.get("sandboxId" / "backgroundSessionId" / ...) which any
  // authenticated user could overwrite with another user's sandbox id —
  // Daytona uses one app-wide API key (single org) so daytona.get(foreignId)
  // would succeed. See packages/web/e2e tests for reproduction.
  const { chat } = auth
  const sandboxId = chat.sandboxId
  const backgroundSessionId = chat.backgroundSessionId
  const previewUrlPattern = chat.previewUrlPattern
  // The sandbox clone directory is fixed per app convention; the client
  // always passed "project" anyway, so the value lives here now.
  const repoName = "project"

  if (!sandboxId || !backgroundSessionId) {
    return jsonResponse(400, {
      error: "Chat has no active sandbox or background session",
    })
  }
  if (!assistantMessageId) return jsonResponse(400, { error: "assistantMessageId is required" })
  const turn: ActiveTurn = { chatId: chat.id, backgroundSessionId, assistantMessageId }

  const daytonaApiKey = process.env.DAYTONA_API_KEY
  if (!daytonaApiKey) {
    return serverConfigError("DAYTONA_API_KEY")
  }

  const encoder = new TextEncoder()
  let isStreamClosed = false

  const stream = new ReadableStream({
    async start(controller) {
      // SSE poll-counter, bumped per wire frame for client reconnect bookkeeping.
      let cursor = cursorParam ? parseInt(cursorParam, 10) : 0
      let heartbeatTimer: NodeJS.Timeout | null = null
      let lastDbPersist = Date.now()
      // Signature of the last "update" sent — skip resends when the snapshot
      // hasn't changed.
      let lastSentSig: string | null = null

      const sendEvent = (event: string, data: object) => {
        if (isStreamClosed) return
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
          )
        } catch (err) {
          console.error("[agent/stream] sendEvent failed, marking stream closed:", err)
          isStreamClosed = true
        }
      }

      // Only the current turn can update its assistant placeholder. A final
      // write is guarded by the exclusive finalization claim.
      const persistSnapshot = async (snap: AgentSnapshot, finalizationClaimId?: string) => {
        const result = await persistAgentSnapshot({
          prisma,
          turn,
          snapshot: snap,
          finalizationClaimId,
        })
        lastDbPersist = Date.now()
        return result.persisted
      }

      const closeStream = () => {
        isStreamClosed = true
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer)
          heartbeatTimer = null
        }
        try {
          controller.close()
        } catch {
          /* already closed */
        }
      }

      try {
        const daytona = new Daytona({ apiKey: daytonaApiKey, requestTimeoutMs: 15_000 })
        const sandbox = await getSandboxOrExpired(daytona, sandboxId)
        if (sandbox instanceof Response) {
          const failure = MISSING_SANDBOX_FAILURE
          if (await finalizeSandboxFailure({ daytona, turn, failure })) {
            sendEvent("complete", { status: "error", error: failure.reason, code: failure.code, cursor })
          }
          closeStream()
          return
        }
        const sessionOpts = {
          repoPath: `${PATHS.SANDBOX_HOME}/${repoName}`,
          previewUrlPattern: previewUrlPattern || undefined,
        }

        heartbeatTimer = setInterval(() => {
          sendEvent("heartbeat", { cursor, timestamp: Date.now() })
        }, HEARTBEAT_INTERVAL)

        // Each iteration: take a cumulative snapshot of the agent's event log
        // (source of truth = file in the sandbox), send it to the client, and
        // periodically persist it to the DB. The route holds NO accumulator
        // state — the snapshot is re-derived from the file each time, so a
        // new SSE connection (reconnect) automatically reconstructs full state.
        let lastSnap: AgentSnapshot | null = null
        let consecutiveSnapshotFailures = 0
        while (!isStreamClosed) {
          const snap = await snapshotBackgroundAgent(
            sandbox,
            backgroundSessionId,
            sessionOpts,
            lastSnap
          )

          if (snap.sandboxFailure) {
            sendEvent("phase", { phase: "cleaning" })
            if (await finalizeSandboxFailure({ daytona, turn, sandbox, failure: snap.sandboxFailure, snapshot: snap })) {
              if (snap.content || snap.toolCalls.length || snap.contentBlocks.length) {
                cursor += 1
                sendEvent("update", {
                  status: "error", content: snap.content, toolCalls: snap.toolCalls,
                  contentBlocks: snap.contentBlocks, sessionId: snap.sessionId,
                  error: snap.sandboxFailure.reason, code: snap.sandboxFailure.code, cursor,
                })
              }
              sendEvent("complete", { status: "error", error: snap.sandboxFailure.reason, code: snap.sandboxFailure.code, cursor })
            }
            closeStream()
            return
          }

          if (snap.transientReadFailure) {
            consecutiveSnapshotFailures += 1
            if (consecutiveSnapshotFailures < MAX_CONSECUTIVE_SNAPSHOT_FAILURES) {
              // Don't broadcast or persist a fabricated state — the snapshot
              // read just failed, the agent's own output hasn't changed.
              // Retry on the next tick instead.
              await new Promise((resolve) =>
                setTimeout(resolve, BACKEND_POLL_INTERVAL)
              )
              continue
            }
            // A transport failure is not a terminal agent failure. Leave the
            // durable turn attached so Reload or cron can read it again.
            throw new Error("Lost connection to the agent session; reload to reconnect")
          } else {
            consecutiveSnapshotFailures = 0
            lastSnap = snap
          }

          // Hash the full wire payload so any mutation that would change
          // what we'd send (including in-place tool_end output attachment,
          // see buildContentBlocks) changes the signature. The previous
          // length-tuple version skipped tool_end updates because tool
          // output is attached in place without changing any array length.
          const sig = createHash("sha1")
            .update(
              JSON.stringify({
                status: lastSnap.status,
                content: lastSnap.content,
                toolCalls: lastSnap.toolCalls,
                contentBlocks: lastSnap.contentBlocks,
                error: lastSnap.error ?? "",
              })
            )
            .digest("hex")
          if (sig !== lastSentSig) {
            lastSentSig = sig
            cursor += 1
            sendEvent("update", {
              status: lastSnap.status,
              content: lastSnap.content,
              toolCalls: lastSnap.toolCalls,
              contentBlocks: lastSnap.contentBlocks,
              cursor,
              sessionId: lastSnap.sessionId,
              error: lastSnap.error,
            })
          }

          if (lastSnap.status === "completed" || lastSnap.status === "error") {
            // The agent is done; the rest is bookkeeping. Say which step is running
            // ("phase"), so the chat doesn't look like the agent is still running and
            // a step that hangs is visible. Sent before the claim: another finalizer
            // owning this turn is cleaning it up all the same.
            sendEvent("phase", { phase: "cleaning" })
            const finalizationClaimId = await claimTurnFinalization(turn)
            if (!finalizationClaimId) {
              // A concurrent stream/cron (or a newer turn) already owns it.
              closeStream()
              return
            }
            let pushInfo: PushInfo | undefined
            let uncommittedFilesCount: number | undefined
            let hasCommits: boolean | undefined
            let finalSnapshotSaved = false
            let turnReleased = false
            // Populated below (for both completed and error turns) so the
            // web-push notification after the turn is released can name the
            // chat without a second round-trip.
            let notifyChatInfo: { chatId: string; userId: string; chatName?: string; repo?: string } | undefined
            let failureCode = "AGENT_ERROR"
            try {
            const priorFailure = await readTurnFailure(turn)
            failureCode = priorFailure?.code ?? "AGENT_ERROR"
            if (priorFailure) lastSnap = { ...lastSnap, status: "error", error: priorFailure.reason }
            // A turn can end in "error" while its process is still alive — most
            // notably OpenCode, which on a retryable model error (rate/usage
            // limit, overload) retries with unbounded backoff. The snapshot
            // surfaces that error, but the process keeps running and would
            // linger as an orphan until the sandbox is torn down. Reap it.
            // Best-effort and idempotent: a no-op when the process already
            // exited (the common completed/crashed case).
            if (lastSnap.status === "error") {
              const failureReason = lastSnap.error ?? "Unknown error"
              if (!await recordTurnFailure(turn, finalizationClaimId, failureReason, false)) throw new Error("Turn changed before cancellation")
              try {
                await cancelBackgroundAgent(sandbox, backgroundSessionId, sessionOpts, true)
                const after = await snapshotBackgroundAgent(sandbox, backgroundSessionId, sessionOpts)
                if (after.sandboxFailure || after.transientReadFailure || after.status === "running") throw new Error("Cannot confirm failed agent output")
                lastSnap = { ...after, status: "error", error: failureReason, errorKind: lastSnap.errorKind }
              } catch (error) {
                const failure = await inspectSandboxFailure(sandbox)
                if (!failure) throw error
                if (!await finalizeSandboxFailure({ daytona, turn, sandbox, failure, snapshot: lastSnap, claimId: finalizationClaimId })) {
                  throw new Error("Could not save the sandbox failure")
                }
                sendEvent("complete", { status: "error", error: failure.reason, code: failure.code, cursor })
                closeStream()
                return
              }

              // Record the provider failure so it's visible in aggregate — we
              // otherwise have no view over which models/providers are failing.
              try {
                const chatRow = chatId
                  ? await prisma.chat.findUnique({
                      where: { id: chatId },
                      select: { agent: true, model: true },
                    })
                  : null
                logLlmProviderError({
                  userId: auth.userId,
                  agent: chatRow?.agent,
                  model: chatRow?.model,
                  chatId: chatId ?? undefined,
                  source: "stream",
                  error: lastSnap.error ?? "Unknown error",
                  errorKind: lastSnap.errorKind,
                })
              } catch (err) {
                console.error("[agent/stream] logLlmProviderError failed:", err)
              }
            }

            // Save before SDK completion bookkeeping can advance the log pointer.
            if (!await persistSnapshot(lastSnap, finalizationClaimId)) throw new Error("Could not save the final reply; reload to retry")
            if (lastSnap.status === "error" && !await recordTurnFailure(turn, finalizationClaimId, lastSnap.error ?? "Unknown error", true)) {
              throw new Error("Could not save the stopped turn; reload to retry")
            }
            finalSnapshotSaved = true
            try {
              await finalizeTurn(sandbox, backgroundSessionId, sessionOpts)
            } finally {
              // The agent is done: stop the turn's secret placeholders from
              // working until the next turn mounts them again. In a finally, as
              // the chat is still released below when finalizeTurn throws.
              await releaseTurnSecrets(daytona, sandbox)
            }

            // Meter token/cost usage via tokscale while the sandbox is still
            // alive (best-effort). This is the live-stream completion path; the
            // agent-lifecycle cron only meters turns that finish without a
            // connected stream. Attribution comes from the assistant message
            // stamped at send time.
            sendEvent("phase", { phase: "usage" })
            if (chatId && assistantMessageId && lastSnap.sessionId) {
              try {
                const [chatRow, asstMsg] = await Promise.all([
                  prisma.chat.findUnique({
                    where: { id: chatId },
                    select: { userId: true, agent: true },
                  }),
                  prisma.message.findUnique({
                    where: { id: assistantMessageId },
                    select: { metadata: true },
                  }),
                ])
                if (chatRow) {
                  await meterAssistantTurn(sandbox, {
                    userId: chatRow.userId,
                    chatId,
                    messageId: assistantMessageId,
                    messageMetadata: asstMsg?.metadata,
                    agent: chatRow.agent,
                    sessionId: lastSnap.sessionId,
                  })
                }
              } catch (err) {
                console.error("[agent/stream] meterAssistantTurn failed:", err)
              }
            }

            // Auto-push BEFORE releasing the chat from "running". The push is
            // backend-owned (autoPushChat) — this SSE handler is just a fast
            // trigger for it. Releasing first (backgroundSessionId → null) would
            // exclude the agent-lifecycle cron, so a crash mid-push would strand
            // the commits; pushing first means a dead request simply falls back
            // to the cron, which finalizes identically. Populated when the push
            // advances the remote, so the client can raise a "new push" toast.
            if (chatId) {
              const chat = await prisma.chat.findUnique({
                where: { id: chatId },
                select: { branch: true, repo: true, userId: true, displayName: true },
              })
              if (chat) {
                notifyChatInfo = {
                  chatId,
                  userId: chat.userId,
                  chatName: chat.displayName ?? undefined,
                  repo: chat.repo && chat.repo !== "__new__" ? chat.repo : undefined,
                }
              }

              if (lastSnap.status === "completed" && chat?.branch && chat.repo && chat.repo !== "__new__") {
                sendEvent("phase", { phase: "pushing" })
                pushInfo =
                  (await autoPushChat({
                    sandbox,
                    repoPath: sessionOpts.repoPath,
                    chatId,
                    userId: chat.userId,
                    branch: chat.branch,
                  })) ?? undefined
              }

              // Independent of auto-push: a new-repo chat has no remote to
              // push to, but the uncommitted-files banner still needs this
              // count so it can nudge the user to create a repo.
              if (lastSnap.status === "completed" && chat) {
                sendEvent("phase", { phase: "checking" })
                const warning = await refreshUncommittedFilesWarning({
                  sandbox,
                  repoPath: sessionOpts.repoPath,
                  chatId,
                  backgroundSessionId,
                })
                uncommittedFilesCount = warning?.uncommittedFilesCount
                hasCommits = warning?.hasCommits
              }
            }

            // Now that the push is done, release the chat from "running".
            } finally {
              if (finalSnapshotSaved) {
                try {
                  turnReleased = await releaseTurn(
                    turn, finalizationClaimId,
                    lastSnap.status === "error" ? "error" : "ready",
                    lastSnap.sessionId,
                  )
                } finally {
                  if (!turnReleased) await abandonFinalization(turn, finalizationClaimId)
                }
              } else {
                await abandonFinalization(turn, finalizationClaimId)
              }
            }
            if (!turnReleased) { closeStream(); return }

            // Check conflict state to include in complete event
            // This allows the frontend to update the warning icon after agent resolves conflicts
            let conflictState: { inRebase: boolean; inMerge: boolean; conflictedFiles: string[] } | undefined
            sendEvent("phase", { phase: "checking" })
            try {
              const rebaseCheck = await sandbox.process.executeCommand(
                `test -d ${sessionOpts.repoPath}/.git/rebase-merge -o -d ${sessionOpts.repoPath}/.git/rebase-apply && echo "yes" || echo "no"`
              )
              const inRebase = rebaseCheck.result.trim() === "yes"

              const mergeHeadCheck = await sandbox.process.executeCommand(
                `test -f ${sessionOpts.repoPath}/.git/MERGE_HEAD && echo "yes" || echo "no"`
              )
              const inMerge = mergeHeadCheck.result.trim() === "yes"

              let conflictedFiles: string[] = []
              if (inRebase || inMerge) {
                const conflictResult = await sandbox.process.executeCommand(
                  `cd ${sessionOpts.repoPath} && git diff --name-only --diff-filter=U 2>&1`
                )
                conflictedFiles = conflictResult.result.trim().split("\n").filter(Boolean)
              }

              conflictState = { inRebase, inMerge, conflictedFiles }
            } catch {
              // Best effort - don't fail the complete event if we can't check conflict state
            }

            sendEvent("complete", {
              status: lastSnap.status,
              sessionId: lastSnap.sessionId,
              error: lastSnap.error,
              errorKind: lastSnap.errorKind,
              code: lastSnap.status === "error" ? failureCode : undefined,
              cursor,
              conflictState,
              push: pushInfo,
              uncommittedFilesCount,
              hasCommits,
            })

            // Web push, after "complete" so the client's own notification
            // isn't held up by it. Same gating as the client
            // (lib/hooks/useStreaming.ts): one notification per turn,
            // combining "finished" and "committed". Awaited before
            // closeStream() because a serverless function may be torn down
            // once the response ends; notifyTurnCompletion never throws, and
            // each send is capped by a timeout (lib/server/push.ts).
            if (notifyChatInfo) {
              await notifyTurnCompletion({
                userId: notifyChatInfo.userId,
                chatId: notifyChatInfo.chatId,
                chatName: notifyChatInfo.chatName,
                status: lastSnap.status === "error" ? "error" : "completed",
                push: pushInfo ? { ...pushInfo, repo: notifyChatInfo.repo } : undefined,
              })
            }
            closeStream()
            return
          }

          if (Date.now() - lastDbPersist >= DB_PERSIST_INTERVAL) {
            await persistSnapshot(lastSnap)
          }

          if (isStreamClosed) break
          // Still running: hand over to a fresh connection (see STREAM_SELF_CLOSE_MS).
          // No "complete" event, so the client just reconnects.
          if (Date.now() - streamStartedAt >= STREAM_SELF_CLOSE_MS) {
            closeStream()
            break
          }

          await new Promise((resolve) =>
            setTimeout(resolve, BACKEND_POLL_INTERVAL)
          )
        }

        // Client disconnected - flush last known state
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer)
          heartbeatTimer = null
        }
        if (lastSnap) {
          await persistSnapshot(lastSnap)
        }
      } catch (error) {
        console.error("[agent/stream] Error:", error)
        const message = formatAgentError(error)

        // Keep the execution identity on transport or persistence failures.
        // Clearing it here would prevent both Reload and cron from recovering
        // output that still exists in the sandbox.
        sendEvent("error", { error: message, cursor })
        closeStream()
      }
    },

    cancel() {
      // Stream cancelled (client disconnected, browser closed, network issue, etc.)
      // We intentionally do NOT stop the agent here - the agent should keep running
      // in the background so the user can reconnect later.
      // Use POST /api/agent/stop to explicitly stop an agent.
      isStreamClosed = true
    },
  })

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  })
}
