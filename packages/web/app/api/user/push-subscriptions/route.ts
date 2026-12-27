/**
 * /api/user/push-subscriptions
 *
 * POST   → register (or re-register) this browser's PushManager subscription
 *          for web push. Upserted on `endpoint`, which PushManager guarantees
 *          is unique per browser/device/origin — re-subscribing the same
 *          device just refreshes its keys and reassigns it to the calling
 *          user (e.g. after a sign-out/sign-in on a shared machine).
 * DELETE → unregister a subscription the caller owns. Called when the user
 *          turns off push in Settings, or when the browser's own
 *          subscription has gone away (the service worker calls this before
 *          re-subscribing on a `pushsubscriptionchange` event).
 *
 * The Expo mobile client (tushcmd/backgrounder-mobile) will register through
 * this same endpoint later with kind: "expo" — not accepted yet (see
 * ALLOWED_KINDS below).
 */
import { NextRequest } from "next/server"
import { prisma } from "@/lib/db/prisma"
import { requireAuth, isAuthError, badRequest, forbidden, internalError } from "@/lib/db/api-helpers"

const ALLOWED_KINDS = ["web"] as const
type AllowedKind = (typeof ALLOWED_KINDS)[number]

interface SubscribeBody {
  endpoint?: unknown
  keys?: { p256dh?: unknown; auth?: unknown }
  kind?: unknown
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0
}

/** True for a JSON object (not null, not an array, not a primitive). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** Exact hosts of the browser push services we deliver to. */
const PUSH_SERVICE_HOSTS = ["fcm.googleapis.com"]
/** Host suffixes for push services that shard across subdomains. */
const PUSH_SERVICE_HOST_SUFFIXES = [
  ".push.services.mozilla.com",
  ".push.apple.com",
  ".notify.windows.com",
]

/**
 * The server POSTs to whatever endpoint is stored here, so only accept https
 * URLs on a known browser push service — otherwise a user could register an
 * arbitrary URL (an internal address, say) and make the server request it.
 */
function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return false
  }
  if (url.protocol !== "https:") return false
  const host = url.hostname.toLowerCase()
  return (
    PUSH_SERVICE_HOSTS.includes(host) ||
    PUSH_SERVICE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
  )
}

export async function POST(req: NextRequest): Promise<Response> {
  const authResult = await requireAuth()
  if (isAuthError(authResult)) return authResult
  const { userId } = authResult

  let parsed: unknown
  try {
    parsed = await req.json()
  } catch {
    return badRequest("Invalid JSON body")
  }
  if (!isPlainObject(parsed)) {
    return badRequest("Request body must be a JSON object")
  }
  const body = parsed as SubscribeBody

  if (!isNonEmptyString(body.endpoint)) {
    return badRequest("endpoint is required")
  }
  if (!isAllowedPushEndpoint(body.endpoint)) {
    return badRequest("endpoint must be an https URL on a supported push service")
  }
  const kind: AllowedKind = isNonEmptyString(body.kind) && ALLOWED_KINDS.includes(body.kind as AllowedKind)
    ? (body.kind as AllowedKind)
    : "web"
  if (kind === "web" && (!isNonEmptyString(body.keys?.p256dh) || !isNonEmptyString(body.keys?.auth))) {
    return badRequest("keys.p256dh and keys.auth are required for a web subscription")
  }

  try {
    await prisma.pushSubscription.upsert({
      where: { endpoint: body.endpoint },
      // A subscription endpoint re-registering under a different signed-in
      // user (shared machine) reassigns ownership rather than erroring —
      // the browser, not the account, owns the endpoint.
      update: { userId, kind, p256dh: body.keys?.p256dh as string, auth: body.keys?.auth as string },
      create: {
        userId,
        kind,
        endpoint: body.endpoint,
        p256dh: body.keys?.p256dh as string,
        auth: body.keys?.auth as string,
      },
    })
    return Response.json({ ok: true })
  } catch (error) {
    return internalError(error)
  }
}

interface UnsubscribeBody {
  endpoint?: unknown
}

export async function DELETE(req: NextRequest): Promise<Response> {
  const authResult = await requireAuth()
  if (isAuthError(authResult)) return authResult
  const { userId } = authResult

  let parsed: unknown
  try {
    parsed = await req.json()
  } catch {
    return badRequest("Invalid JSON body")
  }
  if (!isPlainObject(parsed)) {
    return badRequest("Request body must be a JSON object")
  }
  const body = parsed as UnsubscribeBody

  if (!isNonEmptyString(body.endpoint)) {
    return badRequest("endpoint is required")
  }

  try {
    const existing = await prisma.pushSubscription.findUnique({ where: { endpoint: body.endpoint } })
    // Already gone (e.g. a double-unsubscribe race) — treat as success.
    if (!existing) return Response.json({ ok: true })
    if (existing.userId !== userId) return forbidden("Not your subscription")

    await prisma.pushSubscription.delete({ where: { endpoint: body.endpoint } })
    return Response.json({ ok: true })
  } catch (error) {
    return internalError(error)
  }
}
