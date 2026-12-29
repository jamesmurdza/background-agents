/**
 * Shared "a turn just finished" notification path: honors the same
 * notifyOnAgentFinished/notifyOnAgentCommitted settings the client applies
 * for toasts/browser/Electron notifications (see lib/hooks/useStreaming.ts),
 * and sends a web push (and an Expo push to the user's phones) covering whichever facts apply — one notification per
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
import { sendExpoPushToUser } from "./expo-push"

/** Body sent to phones for a chat that has no name. */
const EXPO_GENERIC_BODY = "Open Backgrounder to see the result."
/** Keeps a long chat name from being cut off awkwardly by the OS. */
const EXPO_MAX_NAME_LENGTH = 100

/**
 * Phones get the chat's name under the headline. Expo's push service (and FCM
 * or APNs after it) sees this in plaintext, so the name is the only
 * user-written text sent that way; commit details and repo names stay off it.
 */
function expoBody(chatName?: string): string {
  const name = chatName?.trim()
  if (!name) return EXPO_GENERIC_BODY
  return name.length > EXPO_MAX_NAME_LENGTH ? `${name.slice(0, EXPO_MAX_NAME_LENGTH - 1)}…` : name
}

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

    // Web push is end-to-end encrypted, so it carries the full text. Expo's
    // service sees the payload in plaintext, so phones get the headline and
    // the chat's name; commit details stay off it.
    const results = await Promise.allSettled([
      sendWebPushToUser(ctx.userId, { title, body, chatId: ctx.chatId }),
      sendExpoPushToUser(ctx.userId, { title, body: expoBody(ctx.chatName), chatId: ctx.chatId }),
    ])
    // One channel failing (e.g. a database error) must not stop the other.
    for (const result of results) {
      if (result.status === "rejected") {
        console.error("[turn-completion-notifier] a push channel failed", result.reason)
      }
    }
  } catch (err) {
    console.error("[turn-completion-notifier] failed to notify turn completion", err)
  }
}
