/**
 * Emails a scheduled job's owner when one of its runs finishes. Called by the
 * agent-lifecycle cron right after it writes the run's final status
 * (finalizeScheduledRun / failScheduledRun).
 *
 * Who gets an email is the AND of two switches:
 *   - account-wide Settings.emailScheduledRuns: "all" | "failures" | "off"
 *   - per-job ScheduledJob.emailNotifications
 */

import { prisma } from "@/lib/db/prisma"
import { DEFAULT_SETTINGS } from "@/lib/storage"
import { NEW_REPOSITORY, type Settings } from "@/lib/types"
import { buildScheduledRunEmail, shouldEmailScheduledRun } from "./scheduled-run-email"
import { sendEmail } from "./tinysend"

function appBaseUrl(): string {
  return (process.env.NEXTAUTH_URL ?? "http://localhost:4000").replace(/\/$/, "")
}

/**
 * Best-effort: never throws. An email that fails to send must not fail the
 * run, count as a job strike, or stall the cron loop over other runs.
 */
export async function notifyScheduledRunFinished(
  runId: string,
  { autoDisabled = false }: { autoDisabled?: boolean } = {}
): Promise<void> {
  try {
    const run = await prisma.scheduledJobRun.findUnique({
      where: { id: runId },
      include: {
        job: { include: { user: { select: { email: true, settings: true } } } },
      },
    })
    if (!run) return

    const { job } = run
    const settings = (job.user.settings as Partial<Settings> | null) ?? {}
    const preference = settings.emailScheduledRuns ?? DEFAULT_SETTINGS.emailScheduledRuns
    if (!shouldEmailScheduledRun(preference, job.emailNotifications, run.status)) return

    const to = job.user.email
    if (!to) {
      console.warn(`[email] No email address for user ${job.userId}, skipping scheduled run ${run.id} notification`)
      return
    }

    const status = run.status as "completed" | "error"
    const { subject, html, text } = buildScheduledRunEmail({
      appUrl: appBaseUrl(),
      jobId: job.id,
      jobName: job.name,
      repo: job.repo === NEW_REPOSITORY ? null : job.repo,
      baseBranch: run.baseBranch,
      branch: run.branch,
      status,
      error: run.error,
      startedAt: run.startedAt,
      completedAt: run.completedAt ?? new Date(),
      commitCount: run.commitCount,
      prUrl: run.prUrl,
      prNumber: run.prNumber,
      chatId: run.chatId,
      autoDisabled,
    })

    await sendEmail({
      to,
      subject,
      html,
      text,
      tag: status === "error" ? "scheduled-run.failed" : "scheduled-run.completed",
      metadata: { runId: run.id, jobId: job.id },
      // The cron can revisit a run (overlapping ticks, retries); one run, one email.
      idempotencyKey: `scheduled-run-${run.id}`,
    })
  } catch (err) {
    // Notification is best-effort — the run's status is already saved, and a
    // provider outage shouldn't surface as a job failure.
    console.error(
      `[email] Failed to send scheduled run ${runId} notification:`,
      err instanceof Error ? err.message : err
    )
  }
}
