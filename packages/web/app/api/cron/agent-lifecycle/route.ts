import { Daytona } from "@daytonaio/sdk"
import { addMinutes, differenceInMinutes } from "date-fns"

import { prisma } from "@/lib/db/prisma"
import { logLlmProviderError } from "@/lib/db/activity-log"
import { UsageLimitError } from "@/lib/db/usage-limit"

import { INTERACTIVE_HARD_TIMEOUT, SCHEDULED_HARD_TIMEOUT } from "./_lib/constants"
import { resolveUserRunLimit } from "./_lib/user-run-limit"
import { creditBudgetExhausted, CREDIT_GUARD_STOP_REASON } from "./_lib/credit-guard"
import { monitorAgent, stopAgent } from "./_lib/monitor"
import { startJobExecution, finalizeScheduledRun, failScheduledRun } from "./_lib/scheduled"
import { finalizeInteractiveChat, markChatError, stopInteractiveChat } from "./_lib/interactive"

// maxDuration configures the timeout for this Vercel function. Vercel Pro
// plan allows up to 5 minutes for cron jobs.
export const maxDuration = 300

// Only applies to an SDK-confirmed prepared execution, not to unreadable
// metadata. Expiry invokes the fenced stop finalizer; it never resets the DB
// owner on the assumption that a slow start cannot still arrive.
const PREPARED_LAUNCH_TIMEOUT_MS = 2 * 60 * 1000

// =============================================================================
// Main Handler
// =============================================================================
// Orchestrates the four phases of the agent lifecycle each cron tick:
//   1. Dispatch due scheduled jobs (create pending run records)
//   2. Start pending scheduled runs (spin up sandboxes + agents)
//   3. Monitor running interactive chats (complete / error / timeout)
//   4. Monitor running scheduled job runs (complete / error / timeout)
// The heavy lifting for each phase lives in ./_lib.

export async function GET(req: Request) {
  // Verify cron secret (skip auth if not configured, for local development)
  const cronSecret = process.env.CRON_SECRET
  if (cronSecret && req.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return new Response("Unauthorized", { status: 401 })
  }

  const daytonaApiKey = process.env.DAYTONA_API_KEY
  if (!daytonaApiKey) {
    return Response.json({ error: "DAYTONA_API_KEY not configured" }, { status: 500 })
  }

  const now = new Date()
  const daytona = new Daytona({ apiKey: daytonaApiKey, requestTimeoutMs: 15_000 })

  const results = {
    dispatchedJobs: 0,
    startedPendingRuns: 0,
    monitoredInteractive: 0,
    monitoredScheduled: 0,
    completedInteractive: 0,
    completedScheduled: 0,
    timedOutInteractive: 0,
    timedOutScheduled: 0,
    skippedOverLimit: 0,
    stoppedOutOfCredits: 0,
    errors: [] as string[],
  }

  try {
    // =========================================
    // 1. Dispatch Due Scheduled Jobs
    // =========================================
    const dueJobs = await prisma.scheduledJob.findMany({
      where: {
        enabled: true,
        isDraft: false,
        nextRunAt: { lte: now },
        runs: { none: { status: "running" } },
      },
      include: {
        runs: {
          where: { status: "running" },
          take: 1,
        },
      },
    })

    for (const job of dueJobs) {
      try {
        // Create run record
        await prisma.scheduledJobRun.create({
          data: { jobId: job.id, status: "pending" },
        })

        // Update next run time
        await prisma.scheduledJob.update({
          where: { id: job.id },
          data: { nextRunAt: addMinutes(now, job.intervalMinutes) },
        })

        results.dispatchedJobs++
      } catch (err) {
        results.errors.push(`Failed to dispatch job ${job.id}: ${err}`)
      }
    }

    // =========================================
    // 2. Start Pending Scheduled Runs
    // =========================================
    // Drafts shouldn't have pending runs (the run-now endpoint blocks them),
    // but filter here too so a stale row from before this guard can't sneak
    // through the cron.
    const pendingRuns = await prisma.scheduledJobRun.findMany({
      where: { status: "pending", job: { isDraft: false } },
      include: { job: true },
    })

    for (const run of pendingRuns) {
      try {
        await startJobExecution(run.job, run, daytona)
        results.startedPendingRuns++
      } catch (err) {
        // A spent daily balance isn't a job failure: record it on the run so
        // the user can see why it didn't run, but leave the job enabled and
        // its failure streak untouched. The balance resets at UTC midnight and
        // nextRunAt was already advanced at dispatch, so the job resumes on
        // its own.
        if (err instanceof UsageLimitError) {
          await failScheduledRun(run, err.message, daytona, { countFailure: false })
          results.skippedOverLimit++
          continue
        }
        await failScheduledRun(run, `Failed to start: ${err}`, daytona)
        results.errors.push(`Failed to start run ${run.id}: ${err}`)
      }
    }

    // =========================================
    // 3. Monitor Interactive Chats
    // =========================================
    const runningChats = await prisma.chat.findMany({
      where: {
        status: "running",
        sandboxId: { not: null },
        backgroundSessionId: { not: null },
        scheduledJobRun: null, // Only interactive chats (no linked run)
      },
      include: {
        messages: {
          where: { role: "assistant" },
          orderBy: { timestamp: "desc" },
          take: 1,
        },
        // isAdmin/settings: to resolve this chat's own hard timeout, which an
        // admin may have overridden from their Developer settings.
        user: { select: { isAdmin: true, settings: true } },
      },
    })

    for (const chat of runningChats) {
      results.monitoredInteractive++

      try {
        // Get run start time from last assistant message (when agent started)
        const runStartedAt = chat.messages[0]?.createdAt ?? chat.lastActiveAt
        const totalMinutes = differenceInMinutes(now, runStartedAt)
        const hardTimeout = resolveUserRunLimit(chat.user, INTERACTIVE_HARD_TIMEOUT)

        // Recover completed output before applying running-time limits. A
        // previous final write may have failed after the agent already exited.
        const snapshot = await monitorAgent(
          chat.sandboxId!,
          chat.backgroundSessionId!,
          daytona,
          {
            strictCancellation: true,
            cancelOnError: false,
            onComplete: async (snapshot) => {
              if (await finalizeInteractiveChat(chat, snapshot, daytona)) results.completedInteractive++
            },
            onError: async (error, errorKind, snapshot) => {
              if (!snapshot.sandboxFailure) logLlmProviderError({
                userId: chat.userId,
                agent: chat.agent,
                model: chat.model,
                chatId: chat.id,
                source: "cron-interactive",
                error,
                errorKind,
              })
              await markChatError(chat, error, daytona, snapshot)
            },
          }
        )

        // A snapshot that could not be read at all (sandbox unreachable) must
        // still be subject to the hard timeout. Without this, a sandbox that
        // is gone for good (not just transiently unreachable) leaves this
        // chat "running" forever: every tick fails to read it and bails out
        // below before the timeout check further down ever runs. One
        // unreadable tick is normal and ignored (see monitorAgent), but one
        // that has ALSO been running past its hard timeout is cause enough to
        // force it closed. markChatError's own attempt to confirm the agent's
        // final output is best-effort, so this still tries to stop it
        // cleanly first and only falls back to the last known message if the
        // sandbox truly can't be reached.
        if (!snapshot) {
          if (totalMinutes > hardTimeout) {
            const lastMessage = chat.messages[0]
            if (
              await markChatError(chat, `Run exceeded ${hardTimeout} minute limit`, daytona, {
                status: "error",
                content: lastMessage?.content ?? "",
                toolCalls: [],
                contentBlocks: [],
              })
            ) {
              results.timedOutInteractive++
            }
          }
          continue
        }

        // A terminal session must not fall through into timeout teardown,
        // including when its final snapshot could not yet be saved.
        if (snapshot.status !== "running") continue

        if (snapshot.startupPending) {
          const preparedAt = snapshot.startupPreparedAt
          if (typeof preparedAt === "number" && Number.isFinite(preparedAt) &&
              now.getTime() - preparedAt >= PREPARED_LAUNCH_TIMEOUT_MS) {
            if (await stopInteractiveChat(chat, "Agent startup timed out. Please send your prompt again.", daytona, { onlyIfStartupPending: true })) {
              results.timedOutInteractive++
            }
          }
          continue
        }

        if (totalMinutes > hardTimeout) {
          if (await stopInteractiveChat(chat, `Run exceeded ${hardTimeout} minute limit`, daytona)) {
            results.timedOutInteractive++
          }
          continue
        }

        // Still running: bill what it has spent so far and stop it if the
        // balance can no longer cover the next few minutes. Reuses the snapshot
        // above for the agent session id — without that id there is nothing to
        // meter against.
        if (
          snapshot?.status === "running" &&
          (await creditBudgetExhausted({
            userId: chat.userId,
            chatId: chat.id,
            agent: chat.agent,
            sandboxId: chat.sandboxId,
            agentSessionId: snapshot.sessionId,
            fallbackSessionId: chat.sessionId,
            daytona,
            turnStartedAt: runStartedAt,
            runningMinutes: totalMinutes,
          }))
        ) {
          // markChatError meters once more on the way out, which catches
          // whatever the run spent between the guard's reading and the stop.
          if (await stopInteractiveChat(chat, CREDIT_GUARD_STOP_REASON, daytona)) {
            results.stoppedOutOfCredits++
          }
        }
      } catch (err) {
        results.errors.push(`Failed to monitor chat ${chat.id}: ${err}`)
      }
    }

    // =========================================
    // 4. Monitor Scheduled Job Runs
    // =========================================
    const runningJobs = await prisma.scheduledJobRun.findMany({
      where: { status: "running" },
      include: {
        // isAdmin/settings: to resolve this run's own hard timeout, which an
        // admin may have overridden from their Developer settings.
        job: { include: { user: { select: { isAdmin: true, settings: true } } } },
      },
    })

    for (const run of runningJobs) {
      results.monitoredScheduled++

      try {
        const runningMinutes = differenceInMinutes(now, run.startedAt)
        const hardTimeout = resolveUserRunLimit(run.job.user, SCHEDULED_HARD_TIMEOUT)

        // Hard timeout: default 20 minutes, admin-overridable (see
        // ./_lib/user-run-limit)
        if (runningMinutes > hardTimeout) {
          let agentSessionId: string | undefined
          if (run.sandboxId && run.backgroundSessionId) {
            agentSessionId = await stopAgent(
              run.sandboxId,
              run.backgroundSessionId,
              daytona
            )
          }
          await failScheduledRun(
            run,
            `Run timed out after ${hardTimeout} minutes`,
            daytona,
            {},
            agentSessionId
          )
          results.timedOutScheduled++
          continue
        }

        if (run.sandboxId && run.backgroundSessionId) {
          const snapshot = await monitorAgent(
            run.sandboxId,
            run.backgroundSessionId,
            daytona,
            {
              onComplete: async (snapshot) => {
                await finalizeScheduledRun(run, snapshot, daytona)
                results.completedScheduled++
              },
              onError: async (error, errorKind, snapshot) => {
                if (!snapshot.sandboxFailure) logLlmProviderError({
                  userId: run.job.userId,
                  agent: run.job.agent,
                  model: run.job.model,
                  jobRunId: run.id,
                  source: "cron-scheduled",
                  error,
                  errorKind,
                })
                await failScheduledRun(run, error, daytona, {}, snapshot.sessionId)
              },
            }
          )

          if (
            snapshot?.status === "running" &&
            run.chatId &&
            (await creditBudgetExhausted({
              userId: run.job.userId,
              chatId: run.chatId,
              agent: run.job.agent,
              sandboxId: run.sandboxId,
              agentSessionId: snapshot.sessionId,
              daytona,
              turnStartedAt: run.startedAt,
              runningMinutes,
            }))
          ) {
            await stopAgent(run.sandboxId, run.backgroundSessionId, daytona)
            // countFailure: false — a spent balance says nothing about the job
            // itself, so it must not count toward the 3-strike auto-disable.
            // Same treatment the pre-flight UsageLimitError gets above.
            await failScheduledRun(
              run,
              CREDIT_GUARD_STOP_REASON,
              daytona,
              { countFailure: false },
              snapshot.sessionId
            )
            results.stoppedOutOfCredits++
          }
        }
      } catch (err) {
        results.errors.push(`Failed to monitor run ${run.id}: ${err}`)
      }
    }
  } catch (err) {
    results.errors.push(`Top-level error: ${err}`)
  }

  return Response.json(results)
}
