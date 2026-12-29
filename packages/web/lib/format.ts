/**
 * Shared display formatting helpers for Simple Chat.
 */

/**
 * The final path segment of a file path, for display.
 * "src/lib/foo.ts" → "foo.ts". Falls back to the input when there is no slash.
 */
export function basename(path: string): string {
  return path.split("/").pop() || path
}

/** Compact token count: 950 → "950", 12_345 → "12.3K", 1_200_000 → "1.2M". */
export function fmtTokens(n: number): string {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}K`
  return `${(n / 1_000_000).toFixed(1)}M`
}

/**
 * Format a balance for display: "$5.00", "$4.20", or "<$0.01".
 *
 * A credit is a dollar, so the balance reads as money — "$0.25", not
 * "0.25 credits". The sub-cent case matters: individual turns cost well under a
 * cent on the cheaper providers, so a running total would otherwise read
 * "$0.00" and look broken.
 *
 * For a single ledger entry rather than a balance, use {@link fmtCreditAmount}
 * — "<$0.01" is fine as a summary but useless as the amount of one charge.
 */
export function fmtBalance(n: number): string {
  return n > 0 && n < 0.005 ? "<$0.01" : `$${n.toFixed(2)}`
}

/**
 * Format a credit balance or one movement of it: "$0.2500", "$0.1223", "$0.0044".
 *
 * Four decimals, always, and never "<$0.01" the way {@link fmtBalance} does.
 * Turn costs are multiplied by the provider's pricing multiplier before they
 * reach the balance (see lib/server/credits), which puts a typical charge
 * around a cent and many below it — at two decimals a balance would visibly
 * disagree with the charges that produced it, and half the ledger would read
 * "<$0.01".
 *
 * Unsigned: the balance and the ledger each apply their own sign, since one
 * wants "-$1.20" and the other "+$0.25".
 *
 * Not for money the user pays or for API list value — those are real dollars and
 * belong in {@link fmtBalance}.
 */
export function fmtCreditAmount(n: number): string {
  return `$${Math.abs(n).toFixed(4)}`
}

/** Human-readable file size: "512B", "12KB", "4.2MB", "1.1GB", "2.0TB". */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  const units = ["KB", "MB", "GB", "TB"]
  let size = bytes / 1024
  let i = 0
  while (size >= 1024 && i < units.length - 1) {
    size /= 1024
    i++
  }
  return i === 0 ? `${Math.round(size)}${units[i]}` : `${size.toFixed(1)}${units[i]}`
}

/** Human-friendly duration from a millisecond count: "820 ms", "4.2 s", or "2 m 5 s". */
export function formatDurationMs(ms: number): string {
  if (ms < 1000) return `${ms} ms`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(1)} s`
  const m = Math.floor(seconds / 60)
  const s = Math.round(seconds % 60)
  return `${m} m ${s} s`
}

/**
 * Truncate a prompt down to a short name: its first 5 words, then capped at
 * 40 chars with an ellipsis. Used as a placeholder/fallback name wherever an
 * LLM-generated title isn't available yet (or fails) — see
 * `suggestTitleFromPrompt` (chat titles) and `useCreateScheduledJobFromComposer`
 * (scheduled job names), which both want the same truncation rule so the
 * placeholder looks like the real thing it stands in for.
 *
 * Falls back to `fallback` (default "") when the prompt has no words left
 * after trimming.
 */
export function truncatePromptToName(prompt: string, fallback = ""): string {
  const words = prompt.trim().split(/\s+/).filter(Boolean).slice(0, 5)
  let name = words.join(" ")
  if (name.length > 40) {
    name = name.slice(0, 37) + "..."
  }
  return name || fallback
}
