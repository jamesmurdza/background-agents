/**
 * Server-owned lifecycle for the Codex ChatGPT subscription credential.
 *
 * The invariant this module exists to hold: the real refresh token lives here
 * and nowhere else. Sandboxes get an access token plus a placeholder, so no
 * run can rotate the user's grant and sign them out of their own machine.
 *
 * Refreshes are single-flight per user under a transaction-scoped row lock.
 * Production runs behind a transaction pooler, where session-level advisory
 * locks do not hold (see packages/web/README.md).
 */
import "server-only"
import type { Prisma } from "@prisma/client"
import { prisma } from "@/lib/db/prisma"
import { encrypt, decrypt } from "@/lib/db/encryption"
import { normalizeStoredCredentials } from "@/lib/credentials"
import type { Credentials } from "@/lib/credentials"
import {
  parseCodexCredential,
  credentialFromTokenResponse,
  needsRefresh,
  buildCodexAuthJson,
  type CodexStoredCredential,
} from "@/lib/codex-credentials"
import { refreshCodexTokens, revokeCodexToken, CodexReconnectRequiredError } from "./codex-oauth"
import { pruneCodexSecrets } from "./subscription-secrets"
import { ENDPOINT_MODEL_PREFIX, type Agent, type CredentialId } from "@background-agents/common"

// Typed as CredentialId, not string: normalizeStoredCredentials returns a
// Record keyed by CredentialId, and a widened string index will not compile.
const CREDENTIAL_KEY: CredentialId = "CODEX_CREDENTIALS"

/** Read + decrypt the stored credential outside any transaction. */
export async function readCodexCredential(userId: string): Promise<CodexStoredCredential | null> {
  return prisma.$transaction(async (tx) => readCodexCredentialTx(tx, userId))
}

async function readCodexCredentialTx(
  tx: Prisma.TransactionClient,
  userId: string
): Promise<CodexStoredCredential | null> {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { credentials: true } })
  const stored = normalizeStoredCredentials(user?.credentials as Record<string, unknown> | null)
  const raw = stored[CREDENTIAL_KEY]
  return raw ? parseCodexCredential(decrypt(raw)) : null
}

async function writeCodexCredentialTx(
  tx: Prisma.TransactionClient,
  userId: string,
  cred: CodexStoredCredential | null
): Promise<void> {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { credentials: true } })
  const stored = normalizeStoredCredentials(user?.credentials as Record<string, unknown> | null)
  if (cred) {
    stored[CREDENTIAL_KEY] = encrypt(JSON.stringify(cred))
  } else {
    delete stored[CREDENTIAL_KEY]
  }
  await tx.user.update({
    where: { id: userId },
    data: { credentials: stored as never },
  })
}

/**
 * Take a transaction-scoped lock on the user's row. Everything that reads a
 * refresh token with intent to spend it — or otherwise mutates
 * User.credentials — must hold this first: a rotation lost to a race is the
 * one unrecoverable failure in this design.
 */
async function lockUserRow(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`
}

/**
 * Run `fn` inside a transaction that first takes the user's row lock.
 *
 * Exported so callers OUTSIDE this module that also read-modify-write
 * User.credentials (e.g. the settings PATCH route) take the exact same lock
 * instead of racing it from outside — a plain `findUnique` + `update` on the
 * same column, done without this lock, can commit a stale copy of the
 * credentials blob on top of a rotation that happened in between.
 */
export async function withUserLock<T>(
  userId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  options?: { timeout?: number }
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await lockUserRow(tx, userId)
    return fn(tx)
  }, options)
}

/** Persist a credential (used by the connect flow and by refreshes). */
export async function storeCodexCredential(
  userId: string,
  cred: CodexStoredCredential
): Promise<void> {
  await withUserLock(userId, (tx) => writeCodexCredentialTx(tx, userId, cred))
}

/**
 * Resolve an auth.json ready to inject into a sandbox, refreshing first if the
 * credential has reached its refresh window. Returns null when the user has no
 * usable subscription, so callers fall through to OPENAI_API_KEY.
 */
export async function resolveCodexAuthJson(userId: string): Promise<string | null> {
  const { cred } = await withFreshCredential(userId)
  if (!cred) return null
  return buildCodexAuthJson(cred, Date.now())
}

/**
 * Produce the credentials a run may actually receive, with respect to the
 * Codex ChatGPT subscription.
 *
 * The stored CODEX_CREDENTIALS value is a CodexStoredCredential carrying the
 * REAL refresh token — the one thing that must never reach a sandbox, because
 * the Codex CLI would rotate it and sign the user out on their own machine.
 * `getUserCredentials` decrypts and returns it like any other credential, so
 * every path that builds sandbox env from it has to remove it FIRST and
 * unconditionally: not only when the subscription feature is on, not only
 * when the agent is codex, and not only when a fresh auth.json was
 * successfully rendered. A conditional overwrite leaves the raw stored blob in
 * place whenever the condition does not fire (feature flag off, status
 * needs_reconnect, a transient refresh failure) — which is exactly how the
 * real token leaks.
 *
 * Only after the strip is the rendered auth.json (placeholder refresh token)
 * added back, and only when the subscription actually applies to this run.
 *
 * Both the interactive send path and the scheduled-job path call this; keeping
 * it in one place is what stops the two copies from drifting apart again.
 */
export async function applyCodexSubscription(
  credentials: Credentials,
  userId: string,
  agent: Agent | string | undefined,
  model: string | null | undefined
): Promise<Credentials> {
  // Unconditional, and before anything else can return.
  const next: Credentials = { ...credentials }
  delete next.CODEX_CREDENTIALS

  // A custom endpoint (`endpoint:<id>`) supplies its own auth, so it never
  // takes the subscription path.
  if (agent !== "codex" || model?.startsWith(ENDPOINT_MODEL_PREFIX)) {
    return next
  }

  const authJson = await resolveCodexAuthJson(userId)
  if (authJson) next.CODEX_CREDENTIALS = authJson
  return next
}

/** Result of {@link applyCodexCredentials}. */
export interface CodexCredentialResult {
  credentials: Credentials
  /** True when this run's auth.json came from the shared pool, not the user's own subscription. */
  useSharedCodex: boolean
}

/**
 * {@link applyCodexSubscription}, extended with a shared-pool fallback: when
 * a Codex run has neither the user's own subscription nor their own
 * OPENAI_API_KEY, try the shared pool's donor (see
 * {@link resolveSharedCodexAuthJson}) before giving up.
 *
 * A user's own credential — subscription or API key — always wins over the
 * pool: this never pulls someone off a key they paid for and onto someone
 * else's ChatGPT rate limits. Throws {@link SharedCodexUnavailableError} when
 * the pool is configured but the donor's subscription can't currently serve
 * the run; callers should refuse the run rather than start Codex with no
 * credential at all.
 */
export async function applyCodexCredentials(
  credentials: Credentials,
  userId: string,
  agent: Agent | string | undefined,
  model: string | null | undefined
): Promise<CodexCredentialResult> {
  const own = await applyCodexSubscription(credentials, userId, agent, model)
  const codexSubscriptionRun = agent === "codex" && !model?.startsWith(ENDPOINT_MODEL_PREFIX)
  if (!codexSubscriptionRun || own.CODEX_CREDENTIALS || own.OPENAI_API_KEY) {
    return { credentials: own, useSharedCodex: false }
  }
  const donorId = sharedCodexPoolUserId()
  if (!donorId) {
    console.log(`[codex-credentials] user ${userId}: no own Codex credential and no shared pool configured — run has no Codex credential`)
    return { credentials: own, useSharedCodex: false }
  }
  const authJson = await resolveSharedCodexAuthJson()
  if (!authJson) return { credentials: own, useSharedCodex: false }
  console.log(`[codex-credentials] user ${userId}: running Codex on the shared pool (donor ${donorId})`)
  return { credentials: { ...own, CODEX_CREDENTIALS: authJson }, useSharedCodex: true }
}

interface FreshCredentialResult {
  cred: CodexStoredCredential | null
  /**
   * True when a refresh attempt failed with something other than a terminal
   * CodexReconnectRequiredError (e.g. OpenAI 503s, a timed-out fetch). Lets
   * refreshCodexCredentialForUser tell "OpenAI is having a bad day" apart
   * from "nothing was due" or "genuinely needs reconnect" in cron reporting.
   */
  transientFailure: boolean
  /** True when a new access token was minted and stored. */
  refreshed?: boolean
}

/**
 * The shared read-lock-refresh-write core. Returns the credential to use
 * (null when there is none or it needs reconnecting) plus whether a
 * transient failure occurred along the way. After a refresh, prunes the
 * Daytona secrets of older access tokens (lib/server/subscription-secrets).
 */
async function withFreshCredential(userId: string): Promise<FreshCredentialResult> {
  const result = await refreshUnderLock(userId)
  if (result.refreshed) await pruneCodexSecrets(userId)
  return result
}

async function refreshUnderLock(userId: string): Promise<FreshCredentialResult> {
  return withUserLock(
    userId,
    async (tx) => {
      // Re-read INSIDE the lock: a racing caller may have just refreshed, in
      // which case this sees the rotated token and skips.
      const cred = await readCodexCredentialTx(tx, userId)
      if (!cred) return { cred: null, transientFailure: false }
      if (cred.status === "needs_reconnect") return { cred: null, transientFailure: false }
      if (!needsRefresh(cred, Date.now())) return { cred, transientFailure: false }

      // Only the network call is guarded here. Once refreshCodexTokens
      // resolves, OpenAI has already rotated the token server-side — a
      // failure to persist it past this point is NOT a transient refresh
      // failure (mislabeling it as one would quietly keep serving the
      // now-stale credential while masking that the rotation was lost). Let
      // that failure propagate instead of swallowing it.
      let res
      try {
        res = await refreshCodexTokens(cred.refresh_token)
      } catch (err) {
        if (err instanceof CodexReconnectRequiredError) {
          // Terminal. Never retry a dead refresh token — that is how other
          // Codex integrations leave users permanently stuck.
          await writeCodexCredentialTx(tx, userId, { ...cred, status: "needs_reconnect" })
          return { cred: null, transientFailure: false }
        }
        console.error("[codex-credentials] transient refresh failure:", (err as Error).message)
        // The stored access token has ~24h of life left at this point
        // (that's what the refresh window means), so the run can still
        // proceed.
        const stillValid = Date.now() / 1000 < cred.expires_at
        return { cred: stillValid ? cred : null, transientFailure: true }
      }

      const next = credentialFromTokenResponse(res, cred.account_id, Date.now())
      await writeCodexCredentialTx(tx, userId, next)
      return { cred: next, transientFailure: false, refreshed: true }
    },
    // The refresh call is an outbound fetch to OpenAI made while holding the
    // row lock. Prisma's default interactive-transaction timeout (5s) is
    // tight for a network round trip; a timeout here would abort the
    // transaction AFTER OpenAI has already rotated the token but before we
    // persist it — the one unrecoverable failure this module exists to
    // avoid. Give it more room. (refreshCodexTokens also bounds its own
    // fetch to 8s, so a hang there surfaces as a transient failure well
    // before this fires.)
    { timeout: 15000 }
  )
}

/** Cron entry point: refresh one user's credential if it is due. */
export async function refreshCodexCredentialForUser(
  userId: string
): Promise<"refreshed" | "skipped" | "needs_reconnect" | "transient_failure" | "absent"> {
  const before = await readCodexCredential(userId)
  if (!before) return "absent"
  if (before.status === "needs_reconnect") return "needs_reconnect"
  if (!needsRefresh(before, Date.now())) return "skipped"

  const { cred: after, transientFailure } = await withFreshCredential(userId)
  // Transient first: a refresh that failed against an ALREADY-expired access
  // token returns no usable credential, but the stored credential was not
  // mutated and is not known to be dead. Reporting "needs_reconnect" there
  // would tell the operator (and any alerting built on this) that the user
  // must redo device-code login, when in fact OpenAI simply had a bad minute.
  if (transientFailure) return "transient_failure"
  if (!after) return "needs_reconnect"
  return after.refresh_token === before.refresh_token ? "skipped" : "refreshed"
}

/**
 * Env var naming the user whose connected ChatGPT subscription backs a
 * shared Codex pool for everyone else, the same way the shared Claude pool
 * (lib/claude-credentials) covers users without their own Anthropic
 * credentials. Unset disables the pool entirely — a run with no subscription
 * and no OPENAI_API_KEY then behaves exactly as it did before this existed.
 */
export function sharedCodexPoolUserId(): string | undefined {
  return process.env.CODEX_SHARED_POOL_USER_ID || undefined
}

/**
 * Thrown when the shared Codex pool is configured (CODEX_SHARED_POOL_USER_ID
 * is set) but currently unusable — the donor never connected, needs to
 * reconnect, or a refresh just failed. Distinct from "pool not configured",
 * which is simply not an error: callers treat that as "no credential here",
 * same as any other user with no subscription and no API key.
 */
export class SharedCodexUnavailableError extends Error {
  constructor() {
    super("Shared Codex is temporarily unavailable. Please try again later.")
    this.name = "SharedCodexUnavailableError"
  }
}

/**
 * Resolve the shared pool's rendered auth.json (placeholder refresh token,
 * same as {@link resolveCodexAuthJson}), or null when the pool isn't
 * configured at all. Throws {@link SharedCodexUnavailableError} when a donor
 * IS configured but their subscription can't currently serve a run — callers
 * must refuse the run rather than start Codex with no credential.
 */
export async function resolveSharedCodexAuthJson(): Promise<string | null> {
  const donorId = sharedCodexPoolUserId()
  if (!donorId) return null
  const authJson = await resolveCodexAuthJson(donorId)
  if (!authJson) {
    // No secret in this line — donorId is just a user id, never the
    // credential itself. resolveCodexAuthJson already logs the underlying
    // reason (needs_reconnect / transient refresh failure) when there is one.
    console.error(
      `[codex-credentials] shared pool: donor ${donorId} is configured but has no usable Codex subscription right now`
    )
    throw new SharedCodexUnavailableError()
  }
  return authJson
}

/**
 * Whether the shared Codex pool is currently usable: a donor is configured
 * and their stored credential doesn't need reconnecting. Cheap (no refresh,
 * no network call) so it's safe on the per-request flags path; a credential
 * due for refresh still reads as available here and is refreshed lazily when
 * a run actually draws on it.
 *
 * Logs the reason whenever it reads as unavailable — this is the one place
 * that answers "why doesn't Codex show as available", so leaving it silent
 * makes that question unanswerable from the logs alone.
 */
export async function isCodexSharedPoolAvailable(): Promise<boolean> {
  const donorId = sharedCodexPoolUserId()
  if (!donorId) {
    console.log("[codex-credentials] shared pool: CODEX_SHARED_POOL_USER_ID is not set on this process")
    return false
  }
  const cred = await readCodexCredential(donorId)
  if (!cred) {
    console.log(`[codex-credentials] shared pool: donor ${donorId} has no stored Codex credential`)
    return false
  }
  if (cred.status === "needs_reconnect") {
    console.log(`[codex-credentials] shared pool: donor ${donorId}'s subscription needs reconnecting`)
    return false
  }
  return true
}

/** Drop the credential and revoke the grant with OpenAI (best effort). */
export async function disconnectCodex(userId: string): Promise<void> {
  // Read-then-delete happens inside the SAME lock, so a refresh racing this
  // call can't leave us revoking a token that isn't the one actually stored
  // at delete time.
  const cred = await withUserLock(userId, async (tx) => {
    const existing = await readCodexCredentialTx(tx, userId)
    await writeCodexCredentialTx(tx, userId, null)
    return existing
  })
  if (cred) {
    const revoked = await revokeCodexToken(cred.refresh_token)
    if (!revoked) console.warn("[codex-credentials] revocation failed; grant will age out")
  }
  await pruneCodexSecrets(userId, { all: true })
}
