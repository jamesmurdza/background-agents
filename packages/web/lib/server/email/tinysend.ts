/**
 * Transactional email via Tinysend (https://tinysend.com/developers/transactional).
 *
 * A thin fetch wrapper rather than the `tinysend` SDK — one endpoint, one call
 * site, no need for another dependency. Configured with:
 *
 *   TINYSEND_API_KEY  mailbox-scoped key (sk_mbx_…) — required to send at all.
 *                     Must belong to a Tinysend *Mailbox*; a Newsletter's
 *                     sender can't send transactional mail (422
 *                     mailbox_not_found).
 *   TINYSEND_FROM     optional sender address. Defaults to
 *                     backgrounder-notifications@tinysend.com when unset. With
 *                     a mailbox key, Tinysend sends from that mailbox's
 *                     address (its verified custom domain if it has one), so
 *                     normally leave this unset. Only needed with an
 *                     account-wide sk_ key, to pick the mailbox.
 *
 * With no API key the send is skipped (logged, not thrown), so local dev and
 * tests run without email configured.
 */

const TINYSEND_EMAILS_URL = "https://api.tinysend.com/v1/emails"
/** Don't let a slow email provider stall the lifecycle cron. */
const SEND_TIMEOUT_MS = 10_000
/** Sender used when TINYSEND_FROM is not set. */
const DEFAULT_FROM = "backgrounder-notifications@tinysend.com"

export interface TransactionalEmail {
  to: string
  subject: string
  html: string
  text: string
  /** Dashboard label, e.g. "scheduled-run.failed". */
  tag?: string
  metadata?: Record<string, string>
  /** Tinysend drops a repeat send with the same key within 24h. */
  idempotencyKey?: string
}

export type SendEmailResult =
  | { sent: true; id: string | null }
  | { sent: false; reason: "not_configured" }

/**
 * Send one email. Throws on a non-2xx response or network failure; callers
 * decide whether that's fatal (for notifications it isn't).
 */
export async function sendEmail(email: TransactionalEmail): Promise<SendEmailResult> {
  const apiKey = process.env.TINYSEND_API_KEY
  if (!apiKey) {
    console.warn("[email] TINYSEND_API_KEY not set, skipping send")
    return { sent: false, reason: "not_configured" }
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  }
  if (email.idempotencyKey) headers["Idempotency-Key"] = email.idempotencyKey

  const res = await fetch(TINYSEND_EMAILS_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({
      from: process.env.TINYSEND_FROM || DEFAULT_FROM,
      to: email.to,
      subject: email.subject,
      html: email.html,
      text: email.text,
      ...(email.tag ? { tag: email.tag } : {}),
      ...(email.metadata ? { metadata: email.metadata } : {}),
    }),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  })

  if (!res.ok) {
    // The body is Tinysend's error description — safe to surface (it never
    // echoes the API key), and it's what tells you a 402 is a quota problem.
    const detail = await res.text().catch(() => "")
    throw new Error(`Tinysend responded ${res.status}: ${detail.slice(0, 500)}`)
  }

  const data = (await res.json().catch(() => null)) as { id?: unknown } | null
  return { sent: true, id: typeof data?.id === "string" ? data.id : null }
}
