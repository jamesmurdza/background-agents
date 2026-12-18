"use client"

import { useState } from "react"
import { sandboxErrorDetails } from "@/lib/sandbox-error"
import { HardDrive } from "lucide-react"
import { BaseDialog } from "@/components/modals/BaseDialog"
import { DialogActionButton } from "@/components/ui/dialog-parts"
import type { cleanSandboxCaches } from "@/lib/sandbox-cleanup"

type CleanupResult = Awaited<ReturnType<typeof cleanSandboxCaches>>

export function SandboxCleanupButton({ chatId, sandboxId, isMobile, disabled, onOpenChange, onCleaned, onSettled }: {
  chatId: string
  sandboxId: string
  isMobile?: boolean
  disabled?: boolean
  onOpenChange?: (open: boolean) => void
  onCleaned?: (capacity: CleanupResult["after"]) => void
  onSettled?: () => Promise<void> | void
}) {
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [result, setResult] = useState<CleanupResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  const close = () => {
    if (pending) return
    setOpen(false)
    onOpenChange?.(false)
    if (result) onCleaned?.(result.after)
  }

  const clean = async () => {
    if (pending) return
    setPending(true)
    setError(null)
    try {
      const response = await fetch(`/api/chats/${encodeURIComponent(chatId)}/sandbox/cleanup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sandboxId }),
      })
      if (!response.ok) {
        const text = await response.text()
        let explanation = response.status === 504
          ? "Cleanup timed out. Check usage before trying again."
          : "Could not free disk space. Try again."
        try {
          const body: unknown = JSON.parse(text)
          if (body && typeof body === "object" && "error" in body && typeof body.error === "string") explanation = body.error
        } catch {
          // Proxy errors may be HTML. Keep a stable explanation, never parser output.
          console.warn("[sandbox-cleanup] Non-JSON error response:", response.status)
        }
        throw new Error(explanation)
      }
      const data = await response.json().catch(() => {
        // A successful HTTP response still needs a readable cleanup report.
        throw new Error("Could not confirm cleanup. Check usage before trying again.")
      }) as CleanupResult
      setResult(data)
    } catch (failure) {
      // Keep the dialog open with an explanation so cleanup can be retried.
      console.warn("[sandbox-cleanup] Cleanup request failed:", { chatId, sandboxId, ...sandboxErrorDetails(failure) })
      setError(failure instanceof Error ? failure.message : "Could not free disk space. Try again.")
    } finally {
      setPending(false)
      try { await onSettled?.() } catch {
        // Cleanup is already settled. A refresh failure must not hide its result.
        console.warn("[sandbox-cleanup] Could not refresh chat after cleanup", { chatId, sandboxId })
      }
    }
  }
  const availableMiB = result
    ? Math.floor(Math.min(...result.after.filesystems.map((fs) => fs.availableBytes)) / (1024 * 1024))
    : null

  return (
    <>
      <button
        type="button"
        disabled={disabled || pending}
        className="underline underline-offset-2 hover:no-underline cursor-pointer disabled:opacity-70 disabled:cursor-default"
        onClick={() => { setResult(null); setError(null); setOpen(true); onOpenChange?.(true) }}
      >
        Free disk space
      </button>
      <BaseDialog open={open} onClose={close}
        title="Free disk space" icon={<HardDrive className="h-4 w-4" />} isMobile={isMobile}>
        <div className="space-y-4 text-sm text-foreground">
          <p className="text-muted-foreground">
            Remove npm and pip download caches, Next.js build cache, and dependency caches.
            Your code, installed dependencies, credentials, and agent history are kept.
            Caches will rebuild when needed.
          </p>
          {result && (
            <div role="status" className="space-y-2">
              <p>{result.removedCaches.length ? "Caches removed." : "No caches removed."} {availableMiB} MiB free.</p>
              <p>{result.readyToRetry
                ? "There is enough free space to continue. Close this dialog to return to the chat."
                : "Space or available inodes are still too low. Free more space in the terminal or ask an admin to increase Sandbox resources."}</p>
              {(result.failedCaches.length > 0 || result.skippedCaches.length > 0) && <p>Some caches could not be removed.</p>}
            </div>
          )}
          {error && <p role="alert" className="text-destructive">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" disabled={pending} onClick={close}
              className="rounded-md px-3 py-1.5 hover:bg-accent disabled:opacity-50">
              {result ? "Back to chat" : "Cancel"}
            </button>
            {!result && <DialogActionButton onClick={clean} loading={pending} isMobile={isMobile}>
              {pending ? "Freeing space…" : "Remove caches"}
            </DialogActionButton>}
          </div>
        </div>
      </BaseDialog>
    </>
  )
}
