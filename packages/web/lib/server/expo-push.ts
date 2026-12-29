/**
 * Expo push delivery: sends a notification to every phone a user has
 * registered through the Expo mobile app (PushSubscription rows of kind
 * "expo", where `endpoint` holds the Expo push token), via Expo's push
 * service at https://exp.host/--/api/v2/push/send.
 *
 * Needs no configuration: with no Expo subscriptions registered it is a
 * no-op. EXPO_ACCESS_TOKEN is optional and only needed when the Expo project
 * has "enhanced push security" turned on.
 *
 * Unlike web push, the payload is not end-to-end encrypted: it passes through
 * Expo's servers (and then FCM/APNs) in plaintext. Callers should keep the
 * text short and non-sensitive (a headline and a chat name) and put only
 * identifiers (chatId) in `data`.
 */
import "server-only"
import { prisma } from "@/lib/db/prisma"

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send"
/** Expo accepts at most 100 messages per request. */
const BATCH_SIZE = 100
/**
 * Callers await the push before ending the request (the stream route, the
 * lifecycle cron), so a stalled Expo service must not hold them up.
 */
const SEND_TIMEOUT_MS = 10_000

export interface ExpoPushPayload {
  title: string
  body?: string
  /** Chat to open when the notification is tapped */
  chatId?: string
}

interface ExpoTicket {
  status?: string
  details?: { error?: string }
}

/**
 * Narrow Expo's per-message ticket down to the one case we act on: Expo
 * reporting the token is dead (app uninstalled, token revoked). Anything else
 * is transient or a configuration problem, not a reason to delete the row.
 */
function isDeviceGone(ticket: ExpoTicket | undefined): boolean {
  return ticket?.status === "error" && ticket.details?.error === "DeviceNotRegistered"
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/** Send one batch; returns the ids of subscriptions Expo says are gone. */
async function sendBatch(subs: { id: string; endpoint: string }[], payload: ExpoPushPayload): Promise<string[]> {
  const messages = subs.map((sub) => ({
    to: sub.endpoint,
    title: payload.title,
    body: payload.body,
    sound: "default",
    priority: "high",
    data: payload.chatId ? { chatId: payload.chatId } : {},
  }))

  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
  }
  if (process.env.EXPO_ACCESS_TOKEN) headers.Authorization = `Bearer ${process.env.EXPO_ACCESS_TOKEN}`

  try {
    const res = await fetch(EXPO_PUSH_URL, {
      method: "POST",
      headers,
      body: JSON.stringify(messages),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    })
    if (!res.ok) {
      console.error(`[expo-push] Expo push service responded ${res.status}`)
      return []
    }
    const json = (await res.json()) as { data?: ExpoTicket[] }
    // Tickets come back in the same order as the messages.
    const tickets = Array.isArray(json.data) ? json.data : []
    return subs.filter((_, i) => isDeviceGone(tickets[i])).map((sub) => sub.id)
  } catch (err) {
    console.error("[expo-push] failed to send an Expo push notification", err)
    return []
  }
}

/**
 * Send a push to every "expo" subscription the user has. Best-effort: a failed
 * batch never throws, so one bad request never blocks the rest. Tokens Expo
 * reports as DeviceNotRegistered are pruned so later turns stop retrying them.
 */
export async function sendExpoPushToUser(userId: string, payload: ExpoPushPayload): Promise<void> {
  const subscriptions: { id: string; endpoint: string }[] = await prisma.pushSubscription.findMany({
    where: { userId, kind: "expo" },
    select: { id: true, endpoint: true },
  })
  if (subscriptions.length === 0) return

  const goneIds = (
    await Promise.all(chunk(subscriptions, BATCH_SIZE).map((batch) => sendBatch(batch, payload)))
  ).flat()

  if (goneIds.length > 0) {
    await prisma.pushSubscription.deleteMany({ where: { id: { in: goneIds } } }).catch((err: unknown) => {
      console.error("[expo-push] failed to prune dead subscriptions", err)
    })
  }
}
