/**
 * Verifies the `Authorization: Bearer <CRON_SECRET>` header that cron and
 * maintenance routes expect. Returns a 401 `Response` to short-circuit the
 * handler, or `null` when the request is authorized.
 *
 * Auth is skipped when `CRON_SECRET` isn't configured, for local development
 * — unless `requireInProduction` is set, in which case an unconfigured
 * secret in production is itself unauthorized (prevents an accidentally
 * unprotected prod route).
 */
export function verifyCronSecret(
  req: Request,
  opts: { requireInProduction?: boolean } = {},
): Response | null {
  const cronSecret = process.env.CRON_SECRET
  if (opts.requireInProduction && process.env.NODE_ENV === "production" && !cronSecret) {
    return new Response("Unauthorized", { status: 401 })
  }
  if (cronSecret && req.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return new Response("Unauthorized", { status: 401 })
  }
  return null
}
