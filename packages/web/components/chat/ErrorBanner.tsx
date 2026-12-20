"use client"

import { useState, useRef, useLayoutEffect } from "react"
import { AlertTriangle } from "lucide-react"
import { cn } from "@/lib/utils"

interface ErrorBannerProps {
  message: string
  /** "warning" matches the amber banners, for a stop that isn't a failure. */
  tone?: "error" | "warning"
  isMobile?: boolean
  /** The recovery action (resend the message, or reload the chat history). The
   *  banner unmounts on its own when the parent sees the chat leave its failed
   *  status. */
  onRetry?: () => Promise<void> | void
  /** Label for the action button. Defaults to "Retry". */
  actionLabel?: string
  /** Label shown while the action is running. Defaults to "Retrying…". */
  actionPendingLabel?: string
  /** Starts the prompts waiting behind the failed run, leaving it unfinished. */
  onSkipToQueue?: () => Promise<void> | void
  /** Where a "Report issue" link points (opens in a new tab), for failures a
   *  retry didn't fix. No link when omitted. */
  reportHref?: string
  extraAction?: React.ReactNode
}

export function ErrorBanner({
  message,
  tone = "error",
  isMobile,
  onRetry,
  actionLabel = "Retry",
  actionPendingLabel = "Retrying…",
  onSkipToQueue,
  reportHref,
  extraAction,
}: ErrorBannerProps) {
  const [expanded, setExpanded] = useState(false)
  const [overflow, setOverflow] = useState(false)
  const [pending, setPending] = useState<"retry" | "skip" | null>(null)
  const contentRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const el = contentRef.current
    if (!el) return
    setOverflow(el.scrollHeight > el.clientHeight + 1)
  }, [message, expanded])

  const run = async (kind: "retry" | "skip", action: () => Promise<void> | void) => {
    if (pending) return
    setPending(kind)
    try { await action() } finally { setPending(null) }
  }

  return (
    <div
      data-testid="chat-error-banner"
      className={cn(
        "flex items-start gap-2 rounded-md border px-3 py-2 text-sm",
        tone === "warning"
          ? "border-amber-500/30 bg-amber-500/10 text-foreground"
          : "border-destructive/30 bg-destructive/10 text-destructive"
      )}
    >
      <AlertTriangle className={cn(
        "shrink-0 mt-0.5",
        tone === "warning" ? "h-4 w-4 text-amber-600 dark:text-amber-400" : isMobile ? "h-4 w-4" : "h-3.5 w-3.5"
      )} />
      <div className="min-w-0 flex-1">
        <div
          ref={contentRef}
          className={cn(
            "break-words whitespace-pre-wrap",
            !expanded && (isMobile ? "max-h-32 overflow-hidden" : "max-h-24 overflow-hidden")
          )}
        >
          {message}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          {(overflow || expanded) && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="underline underline-offset-2 hover:no-underline cursor-pointer"
            >
              {expanded ? "Show less" : "Show more"}
            </button>
          )}
          {onRetry && (
            <button
              type="button"
              data-testid="chat-error-retry"
              onClick={() => run("retry", onRetry)}
              disabled={!!pending}
              className="underline underline-offset-2 hover:no-underline cursor-pointer disabled:cursor-default disabled:no-underline disabled:opacity-70"
            >
              {pending === "retry" ? actionPendingLabel : actionLabel}
            </button>
          )}
          {onSkipToQueue && (
            <button
              type="button"
              data-testid="chat-error-skip"
              onClick={() => run("skip", onSkipToQueue)}
              disabled={!!pending}
              className="underline underline-offset-2 hover:no-underline cursor-pointer disabled:cursor-default disabled:no-underline disabled:opacity-70"
            >
              {pending === "skip" ? "Skipping…" : "Skip to queued prompts"}
            </button>
          )}
          {extraAction}
          {reportHref && (
            <a
              data-testid="chat-error-report"
              href={reportHref}
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-2 hover:no-underline cursor-pointer"
            >
              Report issue
            </a>
          )}
        </div>
      </div>
    </div>
  )
}
