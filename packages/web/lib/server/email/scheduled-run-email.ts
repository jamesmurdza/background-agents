/**
 * Content of the "scheduled run finished" email. Pure — no DB, no env — so
 * it's unit-tested directly; scheduled-run-notify.ts gathers the inputs.
 *
 * Deliberately links-only: the agent's output and the job prompt can contain
 * code or secrets from the repo, so neither goes into the email. The chat and
 * PR links behind the user's login are where those live.
 */

import type { EmailScheduledRuns } from "@/lib/types"

/**
 * Whether a finished run should email its owner: the job must not have opted
 * out, and the account preference must cover this outcome.
 */
export function shouldEmailScheduledRun(
  preference: EmailScheduledRuns,
  jobEmailNotifications: boolean,
  status: string
): boolean {
  if (!jobEmailNotifications) return false
  if (status !== "completed" && status !== "error") return false
  if (preference === "off") return false
  if (preference === "failures") return status === "error"
  return true
}

export interface ScheduledRunEmailInput {
  /** Absolute base URL of the app, no trailing slash. */
  appUrl: string
  jobId: string
  jobName: string
  /** "owner/repo", or null for a repo-less job. */
  repo: string | null
  baseBranch: string | null
  branch: string | null
  status: "completed" | "error"
  error: string | null
  startedAt: Date
  completedAt: Date
  commitCount: number
  prUrl: string | null
  prNumber: number | null
  /** Null when the run failed before its chat was created. */
  chatId: string | null
  /** This failure hit the consecutive-failure limit and disabled the job. */
  autoDisabled: boolean
}

export interface RenderedEmail {
  subject: string
  html: string
  text: string
}

/** Longest error text we put in an email — the chat has the rest. */
const MAX_ERROR_CHARS = 500

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return `${hours}h ${minutes}m`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

export function buildScheduledRunEmail(input: ScheduledRunEmailInput): RenderedEmail {
  const failed = input.status === "error"
  const where = input.repo ? ` on ${input.repo}` : ""
  const subject = `${failed ? "❌" : "✅"} "${input.jobName}" ${failed ? "failed" : "finished"}${where}`

  const chatUrl = input.chatId ? `${input.appUrl}/chat/${input.chatId}` : null
  const jobUrl = `${input.appUrl}/jobs/${input.jobId}`
  const settingsHint = "You can change these emails in Settings → Notifications, or turn them off for this job in its options."

  // [label, value] rows shown in both the HTML and the text version.
  const details: [string, string][] = [
    ["Job", input.jobName],
    ["Status", failed ? "Failed" : "Completed"],
  ]
  if (input.repo) {
    details.push(["Repository", input.repo])
    if (input.branch) {
      details.push(["Branch", input.baseBranch ? `${input.baseBranch} → ${input.branch}` : input.branch])
    }
  }
  details.push(["Duration", formatDuration(input.completedAt.getTime() - input.startedAt.getTime())])
  if (input.repo && !failed) {
    details.push(["Commits", String(input.commitCount)])
  }

  const errorText = failed && input.error ? truncate(input.error, MAX_ERROR_CHARS) : null
  const prLabel = input.prNumber ? `View PR #${input.prNumber}` : "View PR"

  // Buttons: chat first (the main link), PR when there is one, and the job
  // page when the run never got a chat or the job is now disabled.
  const links: [string, string][] = []
  if (chatUrl) links.push(["View chat", chatUrl])
  if (input.prUrl) links.push([prLabel, input.prUrl])
  if (!chatUrl || input.autoDisabled) links.push(["Open job", jobUrl])

  const disabledNote = input.autoDisabled
    ? "This job failed 3 times in a row and has been disabled. Re-enable it from the job page."
    : null

  // ---------------------------------------------------------------- text
  const textLines = [
    `Your scheduled agent "${input.jobName}" ${failed ? "failed" : "finished"}${where}.`,
    "",
    ...details.map(([label, value]) => `${label}: ${value}`),
  ]
  if (errorText) textLines.push("", `Error: ${errorText}`)
  if (disabledNote) textLines.push("", `⚠️ ${disabledNote}`)
  textLines.push("", ...links.map(([label, url]) => `${label}: ${url}`))
  textLines.push("", "—", settingsHint)
  const text = textLines.join("\n")

  // ---------------------------------------------------------------- html
  const e = escapeHtml
  const rowsHtml = details
    .map(
      ([label, value]) =>
        `<tr><td style="padding:4px 12px 4px 0;color:#6b7280;white-space:nowrap;vertical-align:top">${e(label)}</td>` +
        `<td style="padding:4px 0;color:#111827">${e(value)}</td></tr>`
    )
    .join("")
  const buttonsHtml = links
    .map(
      ([label, url]) =>
        `<a href="${e(url)}" style="display:inline-block;margin:0 8px 8px 0;padding:8px 14px;border-radius:6px;` +
        `background:#111827;color:#ffffff;text-decoration:none;font-size:14px">${e(label)}</a>`
    )
    .join("")
  const errorHtml = errorText
    ? `<div style="margin:16px 0;padding:12px;border-radius:6px;background:#fef2f2;color:#991b1b;` +
      `font-family:ui-monospace,Menlo,monospace;font-size:13px;white-space:pre-wrap;word-break:break-word">${e(errorText)}</div>`
    : ""
  const disabledHtml = disabledNote
    ? `<p style="margin:16px 0;padding:12px;border-radius:6px;background:#fffbeb;color:#92400e;font-size:14px">⚠️ ${e(disabledNote)}</p>`
    : ""

  const html = `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f9fafb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">
<div style="max-width:560px;margin:0 auto;padding:24px;background:#ffffff;border:1px solid #e5e7eb;border-radius:8px">
<h1 style="margin:0 0 16px;font-size:18px;color:#111827">${e(`${failed ? "❌" : "✅"} "${input.jobName}" ${failed ? "failed" : "finished"}`)}</h1>
<table style="border-collapse:collapse;font-size:14px">${rowsHtml}</table>
${errorHtml}${disabledHtml}
<div style="margin-top:20px">${buttonsHtml}</div>
<p style="margin:24px 0 0;font-size:12px;color:#9ca3af">${e(settingsHint)}</p>
</div>
</body></html>`

  return { subject, html, text }
}
