/**
 * Pure text-formatting for "an agent turn finished" notifications. No DOM or
 * Node dependencies, so this is shared by both the browser notifier
 * (lib/notify.ts) and the server-side web-push path
 * (lib/server/turn-completion-notifier.ts) — the title/body a user sees
 * should be identical whether it arrived as a toast, a browser notification,
 * or a push.
 */

export interface CompletionPush {
  repo?: string
  branch: string
  commits: number
  commitSha?: string
}

export interface CompletionNotificationInfo {
  chatName?: string
  status: "completed" | "error"
  /** Whether the "agent finished" message should be included */
  finished: boolean
  /** Present when a push delivered changes and the user wants commit alerts */
  push?: CompletionPush
}

export interface CompletionNotificationText {
  title: string
  body: string
}

/**
 * Format the "N commits pushed to <target> (sha)" fragment. Prefers the chat's
 * human-friendly name over the git branch; falls back to repo@branch (or the
 * bare branch) only when no chat name is available.
 */
function formatPush(push: CompletionPush, chatName?: string): string {
  const target = chatName
    ? `"${chatName}"`
    : push.repo
    ? `${push.repo}@${push.branch}`
    : push.branch
  const shaSuffix = push.commitSha ? ` (${push.commitSha})` : ""
  // `commits` is best-effort; show the count when known, otherwise a generic
  // message (the push itself is confirmed by the git output).
  const lead =
    push.commits > 0
      ? `${push.commits} ${push.commits === 1 ? "commit" : "commits"} pushed`
      : "Changes pushed"
  return `${lead} to ${target}${shaSuffix}`
}

/**
 * Build the title/body for an agent-completion notification. Both the
 * "finished" and "committed" facts are delivered as a SINGLE notification
 * when both apply — firing two separate OS notifications in the same tick
 * causes macOS to coalesce them (the second silently replaces the first).
 */
export function buildCompletionNotificationText(
  info: CompletionNotificationInfo
): CompletionNotificationText {
  const { chatName, status, finished, push } = info
  const label = chatName ? `"${chatName}"` : "Your agent"

  const parts: string[] = []
  let title: string
  if (status === "error") {
    // A failure dominates the headline; a push won't have happened on error.
    title = "Agent failed"
    parts.push(`${label} stopped with an error.`)
  } else if (finished) {
    title = "Agent finished"
    parts.push(`${label} finished its turn.`)
  } else {
    // Only the commit notification was requested.
    title = "New push"
  }

  if (push) parts.push(formatPush(push, chatName))

  return { title, body: parts.join(" · ") }
}
