import { Prisma } from "@prisma/client"
import { headers } from "next/headers"
import { classifyAgentError } from "@background-agents/sdk"
import { prisma } from "./prisma"
import { getClientIpFromHeaders } from "@/lib/request-ip"

/**
 * Activity action types for tracking user behavior
 */
export type ActivityAction =
  | "login"
  | "logout"
  | "chat_created"
  | "chat_deleted"
  | "message_sent"
  | "sandbox_created"
  | "sandbox_deleted"
  | "settings_updated"
  | "admin_promoted"
  | "admin_demoted"
  | "daily_limit_reached"
  // An LLM provider/model call failed for a turn (auth, balance, rate limit,
  // model unavailable, network, or an otherwise-unclassified model error).
  | "llm_provider_error"
  | "agent_crashed"
  // An admin moved a user's purchased credit balance by hand — a grant, or a
  // correction. Stripe purchases are not logged here; they live in the
  // CreditTransaction ledger with their Stripe ids attached.
  | "credits_adjusted"
  // An admin handed out bonus credits (repo star, PR, issue, …) to one, many
  // or all users from the /admin Credits panel. One row per batch; the
  // per-user rows are in CreditTransaction with metadata.batchId.
  | "credits_bonus_granted"
  // An admin changed a provider's pricing multiplier from the /admin Pricing
  // panel (see lib/db/provider-pricing). The row itself already carries
  // `updatedBy`/`updatedAt`; this is what makes the change show up in the
  // Activity feed alongside everything else an admin does.
  | "provider_pricing_updated"
  // autoPushChat gave up on a turn's push (including its one inline retry).
  // The chat already gets a "Push failed" message with a force-push action;
  // this is what makes the failure visible in aggregate (is one repo/branch
  // failing repeatedly? is this widespread right now?) instead of only ever
  // being seen one chat at a time.
  | "git_push_failed"

/**
 * Metadata types for different actions
 */
export type ActivityMetadata = {
  chatId?: string
  repo?: string
  model?: string
  agent?: string
  targetUserId?: string
  ip?: string
  userAgent?: string
  // llm_provider_error fields:
  /** Coarse failure category from the SDK classifier. */
  category?: string
  /** Where the failure was observed (live stream vs. one of the crons). */
  source?: string
  /** The (truncated) user-facing error string. */
  message?: string
  /** Scheduled-job run id, when the failure came from a scheduled run. */
  jobRunId?: string
  // git_push_failed fields:
  /** The branch autoPushChat was pushing to. */
  branch?: string
  [key: string]: unknown
}

/**
 * Best-effort client IP for the request that caused this activity.
 *
 * Every call site today runs inside a Next.js route handler — including the
 * cron-triggered ones (`app/api/cron/**`) — so `headers()` is normally
 * available. It's wrapped defensively anyway since activity logging should
 * never break the caller (e.g. a unit test that calls `logActivity` directly
 * has no request scope at all).
 *
 * Note: for cron-triggered actions (e.g. `daily_limit_reached` from the
 * agent-lifecycle cron, `message_sent` dispatched by the prompt-queue cron),
 * this captures whatever hit the cron endpoint, not a real end user's
 * browser — there's no live user request to read an IP from in that case.
 */
async function getRequestIp(): Promise<string | undefined> {
  try {
    return getClientIpFromHeaders(await headers())
  } catch (error) {
    console.error(
      "[ActivityLog] Failed to read client IP:",
      error instanceof Error ? error.message : error
    )
    return undefined
  }
}

/**
 * Log a user activity for analytics tracking
 *
 * @param userId - The ID of the user performing the action
 * @param action - The type of action being performed
 * @param metadata - Optional additional data about the action
 */
export async function logActivity(
  userId: string,
  action: ActivityAction,
  metadata?: ActivityMetadata
): Promise<void> {
  try {
    const ip = metadata?.ip ?? (await getRequestIp())
    const fullMetadata: ActivityMetadata | undefined = ip ? { ...metadata, ip } : metadata

    await prisma.activityLog.create({
      data: {
        userId,
        action,
        metadata: fullMetadata ? (fullMetadata as Prisma.InputJsonValue) : undefined,
      },
    })
  } catch (error) {
    // Log errors but don't throw - activity logging should never break the main flow
    console.error("[ActivityLog] Failed to log activity:", {
      userId,
      action,
      error: error instanceof Error ? error.message : error,
    })
  }
}

/**
 * Log activity without awaiting - fire and forget
 * Use this when you don't want to block the response
 */
export function logActivityAsync(
  userId: string,
  action: ActivityAction,
  metadata?: ActivityMetadata
): void {
  logActivity(userId, action, metadata).catch(() => {
    // Errors already logged in logActivity
  })
}

/** Only the first observer to save the turn failure reports it. Never put
 * process output in the feed: it can contain private data. */
export function logAgentCrash(
  userId: string,
  chat: { id: string; agent: string; model?: string | null },
  source: "stream" | "cron-interactive",
  error: string,
): void {
  // Recognized provider failures are already logged by logLlmProviderError.
  if (classifyAgentError(error).category !== "unknown") return
  logActivityAsync(userId, "agent_crashed", {
    chatId: chat.id, agent: chat.agent, model: chat.model ?? undefined, source,
  })
}

/** Cap the error string we persist/print — provider errors can be large JSON. */
const LLM_ERROR_MSG_MAX = 500

export interface LlmProviderErrorContext {
  userId: string
  agent?: string
  model?: string | null
  chatId?: string
  jobRunId?: string
  /** Where the failure was observed. */
  source: "stream" | "cron-interactive" | "cron-scheduled"
  /** The user-facing error string from the agent snapshot. */
  error: string
  /**
   * The snapshot's errorKind, if any. "crash"/"incomplete" are process- or
   * stream-level failures rather than the provider failing.
   */
  errorKind?: "crash" | "incomplete"
}

/**
 * Record an LLM provider/model failure for observability.
 *
 * Motivation: we previously had NO visibility into provider failures. When a
 * model started failing (auth, insufficient balance, rate limit, unavailable
 * model, network) the turn surfaced an error to the one user and vanished —
 * nothing aggregate to look at. This records each such failure in two places:
 *
 *   1. A structured `console.error("[llm-provider-error]", …)` line — immediate,
 *      greppable visibility in the server/Vercel logs.
 *   2. An ActivityLog row (action "llm_provider_error") — durable and queryable
 *      in the admin activity view, filterable by action.
 *
 * Bare process crashes / incomplete streams are skipped unless the captured
 * detail actually classifies as a provider category (e.g. a crash whose
 * captured stderr is an auth failure), since those are infra failures rather
 * than the provider itself failing.
 */
export function logLlmProviderError(ctx: LlmProviderErrorContext): void {
  const { category } = classifyAgentError(ctx.error)

  // Filter out non-provider process/stream failures.
  if (ctx.errorKind && category === "unknown") return

  const message =
    ctx.error.length > LLM_ERROR_MSG_MAX
      ? `${ctx.error.slice(0, LLM_ERROR_MSG_MAX)}…`
      : ctx.error

  const metadata: ActivityMetadata = {
    category,
    agent: ctx.agent,
    model: ctx.model ?? undefined,
    source: ctx.source,
    chatId: ctx.chatId,
    jobRunId: ctx.jobRunId,
    message,
  }

  console.error("[llm-provider-error]", JSON.stringify({ userId: ctx.userId, ...metadata }))
  logActivityAsync(ctx.userId, "llm_provider_error", metadata)
}

/** Cap the error string we persist/print — git error output can be verbose. */
const GIT_PUSH_ERROR_MSG_MAX = 500

export interface GitPushErrorContext {
  userId: string
  chatId: string
  branch: string
  /** The user-facing error string — the same text shown in the chat's "Push failed" message. */
  error: string
}

/**
 * Record a git push failure for observability, mirroring {@link logLlmProviderError}.
 *
 * Motivation: today a failed auto-push is only ever visible one chat at a
 * time, as a "Push failed" message the user has to notice. This gives the
 * same failure durable, aggregate visibility (is one repo/branch failing
 * repeatedly? is this widespread right now, e.g. a GitHub outage?) via:
 *
 *   1. A structured `console.error("[git-push-error]", …)` line — immediate,
 *      greppable visibility in the server/Vercel logs.
 *   2. An ActivityLog row (action "git_push_failed") — durable and queryable
 *      in the admin activity view, filterable by action.
 *
 * Called after autoPushChat has exhausted its retry — not on every attempt —
 * so a transient blip that resolves on retry never shows up here.
 */
export function logGitPushError(ctx: GitPushErrorContext): void {
  const message =
    ctx.error.length > GIT_PUSH_ERROR_MSG_MAX
      ? `${ctx.error.slice(0, GIT_PUSH_ERROR_MSG_MAX)}…`
      : ctx.error

  const metadata: ActivityMetadata = {
    chatId: ctx.chatId,
    branch: ctx.branch,
    message,
  }

  console.error("[git-push-error]", JSON.stringify({ userId: ctx.userId, ...metadata }))
  logActivityAsync(ctx.userId, "git_push_failed", metadata)
}
