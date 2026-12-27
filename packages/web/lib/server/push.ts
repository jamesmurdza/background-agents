/**
 * Web push delivery: sends a notification to every browser a user has
 * subscribed (PushSubscription rows of kind "web"), using the `web-push`
 * library and a VAPID key pair.
 *
 * Disabled unless VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are both set — see
 * .env.example. Without them, sendWebPushToUser is a silent no-op so the rest
 * of the notification path (toasts, browser notifications) keeps working on
 * deployments that haven't configured push.
 */
import "server-only"
// Named imports: web-push 4 is an ES module with no default export.
import { sendNotification, setVapidDetails } from "web-push"
import { prisma } from "@/lib/db/prisma"

export interface WebPushPayload {
  title: string
  body?: string
  /** Chat to focus/navigate to when the notification is clicked */
  chatId?: string
}

/**
 * Socket timeout per send. Callers await the push before ending the request
 * (the stream route, the lifecycle cron), so a stalled push service must not
 * hold them up. Note web-push applies this as a socket-idle timeout, not a
 * cap on the whole request.
 */
const SEND_TIMEOUT_MS = 10_000

let vapidConfigured = false

/** Idempotent; cheap to call before every send. */
function ensureVapidConfigured(): boolean {
  if (vapidConfigured) return true
  const publicKey = process.env.VAPID_PUBLIC_KEY
  const privateKey = process.env.VAPID_PRIVATE_KEY
  if (!publicKey || !privateKey) return false
  // VAPID requires a contact URI; a generic mailto is fine when the operator
  // hasn't set one, since push services only use it to reach them about abuse.
  const subject = process.env.VAPID_SUBJECT ?? "mailto:support@example.com"
  setVapidDetails(subject, publicKey, privateKey)
  vapidConfigured = true
  return true
}

/**
 * Narrow the unknown web-push send error down to the one case we act on:
 * the push service reporting the subscription is gone (expired/unsubscribed
 * on the browser side). 404/410 are the documented codes for that; anything
 * else is a transient or configuration problem, not a reason to delete the
 * subscription.
 */
function isGoneStatus(err: unknown): boolean {
  if (typeof err !== "object" || err === null || !("statusCode" in err)) return false
  const statusCode = (err as { statusCode?: unknown }).statusCode
  return statusCode === 404 || statusCode === 410
}

/**
 * Send a web push notification to every "web" subscription the user has.
 * Best-effort per subscription: a single failed send never throws, so one
 * stale device never blocks notifying the user's other devices. A send that
 * fails because the push service reports the subscription gone (410/404)
 * prunes that row — further turns won't keep retrying a dead endpoint.
 */
export async function sendWebPushToUser(userId: string, payload: WebPushPayload): Promise<void> {
  if (!ensureVapidConfigured()) return

  const subscriptions = await prisma.pushSubscription.findMany({
    where: { userId, kind: "web" },
  })
  if (subscriptions.length === 0) return

  await Promise.all(
    subscriptions.map(async (sub) => {
      try {
        await sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh ?? "", auth: sub.auth ?? "" },
          },
          JSON.stringify(payload),
          { timeout: SEND_TIMEOUT_MS }
        )
      } catch (err) {
        if (isGoneStatus(err)) {
          await prisma.pushSubscription.delete({ where: { id: sub.id } }).catch((deleteErr: unknown) => {
            console.error("[push] failed to prune a dead subscription", deleteErr)
          })
          return
        }
        console.error("[push] failed to send a web push notification", err)
      }
    })
  )
}
