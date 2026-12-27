/**
 * Shared "a turn just finished" notification path: honors the same
 * notifyOnAgentFinished/notifyOnAgentCommitted settings the client applies
 * for toasts/browser/Electron notifications (see lib/hooks/useStreaming.ts),
 * and sends a web push covering whichever facts apply — one notification per
 * turn, combining "finished" and "committed" the same way
 * buildCompletionNotificationText does for the client, so two pushes never
 * land back-to-back for the same turn.
 *
 * Called for interactive chats from whichever path finalizes the turn: the
 * stream route (app/api/agent/stream/route.ts) when a client is attached, or
 * the agent-lifecycle cron (app/api/cron/agent-lifecycle/_lib/interactive.ts)
 * when none is. Both call it only after they've released the turn, so the
 * finalization claim guarantees one notification per turn. Scheduled job
 * runs don't notify yet.
 */
import "server-only"
import { prisma } from "@/lib/db/prisma"
import { DEFAULT_SETTINGS } from "@/lib/storage"
import type { Settings } from "@/lib/types"
import { buildCompletionNotificationText, type CompletionPush } from "@/lib/notification-text"
import { sendWebPushToUser } from "./push"

export interface TurnCompletionContext {
  userId: string
  chatId: string
  chatName?: string
  status: "completed" | "error"
  /** Present when a push delivered changes during this turn */
  push?: CompletionPush
}

/**
 * Best-effort: a failed send (missing VAPID config, a Prisma error, a
 * network blip) never throws back into the caller — it's a notification,
 * not something the turn's success should depend on.
 */
export async function notifyTurnCompletion(ctx: TurnCompletionContext): Promise<void> {
  try {
    const user = await prisma.user.findUnique({
      where: { id: ctx.userId },
      select: { settings: true },
    })
    const settings = (user?.settings as Partial<Settings> | null) ?? {}
    const notifyOnAgentFinished = settings.notifyOnAgentFinished ?? DEFAULT_SETTINGS.notifyOnAgentFinished
    const notifyOnAgentCommitted = settings.notifyOnAgentCommitted ?? DEFAULT_SETTINGS.notifyOnAgentCommitted

    // "Agent committed changes": gated on the push having actually advanced
    // the remote (ctx.push present), not just the user wanting commit alerts.
    const committed = notifyOnAgentCommitted && !!ctx.push
    // "Agent finished": the turn ended (completed or error).
    const finished = notifyOnAgentFinished
    if (!committed && !finished) return

    const { title, body } = buildCompletionNotificationText({
      chatName: ctx.chatName,
      status: ctx.status,
      finished,
      push: committed ? ctx.push : undefined,
    })

    await sendWebPushToUser(ctx.userId, { title, body, chatId: ctx.chatId })
  } catch (err) {
    console.error("[turn-completion-notifier] failed to notify turn completion", err)
  }
}
