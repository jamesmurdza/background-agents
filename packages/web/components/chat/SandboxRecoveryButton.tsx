"use client"

import { useState } from "react"
import { HardDrive } from "lucide-react"
import { sandboxErrorDetails } from "@/lib/sandbox-error"
import { BaseDialog } from "@/components/modals/BaseDialog"
import { DialogActionButton } from "@/components/ui/dialog-parts"
import { cn } from "@/lib/utils"

type SandboxCondition = { state: string; recoverable: boolean | null }

export function SandboxRecoveryButton({ chatId, sandboxId, disabled, isMobile, onReload }: {
  chatId: string; sandboxId: string; disabled?: boolean; isMobile?: boolean; onReload?: () => Promise<void> | void
}) {
  const [open, setOpen] = useState(false)
  const [pendingAction, setPendingAction] = useState<"check" | "recover" | "replace" | null>(null)
  const pending = pendingAction !== null
  const [condition, setCondition] = useState<SandboxCondition | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const endpoint = `/api/chats/${encodeURIComponent(chatId)}/sandbox/recovery`
  const request = async (action?: "recover" | "replace") => {
    if (pending) return
    setPendingAction(action ?? "check")
    setError(null)
    setNotice(null)
    if (!action) { setCondition(null); setConfirmed(false) }
    try {
      const response = await fetch(action ? endpoint : `${endpoint}?sandboxId=${encodeURIComponent(sandboxId)}`, action ? {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sandboxId, action, confirmDataLoss: confirmed }),
      } : undefined)
      const data: unknown = await response.json().catch(() => null)
      if (!response.ok) throw new Error(data && typeof data === "object" && "error" in data && typeof data.error === "string"
        ? data.error : "Could not complete the request. Check again or ask an admin for help.")
      if (!action && data && typeof data === "object" && "state" in data && typeof data.state === "string" && "recoverable" in data && (typeof data.recoverable === "boolean" || data.recoverable === null)) {
        setCondition({ state: data.state, recoverable: data.recoverable })
      } else if (action === "replace") {
        await onReload?.()
        setOpen(false)
      } else if (action === "recover") {
        setCondition(null)
        setNotice("The sandbox is ready and its capacity has been checked. Close this dialog and retry the turn.")
      } else throw new Error("Could not read sandbox state. Check again.")
    } catch (failure) {
      // Leave the dialog usable; failures never imply replacement is safe.
      console.warn("[sandbox-recovery] Request failed:", { chatId, sandboxId, ...sandboxErrorDetails(failure) })
      setError(failure instanceof Error ? failure.message : "Could not check sandbox recovery.")
      if (action) setCondition(null)
    } finally { setPendingAction(null) }
  }
  const unrecoverable = condition?.state === "error" && condition.recoverable === false
  return <>
    <button type="button" disabled={disabled} className="cursor-pointer underline underline-offset-2 disabled:opacity-70"
      onClick={() => { setOpen(true); void request() }}>Check sandbox</button>
    <BaseDialog open={open} onClose={() => { if (!pending) setOpen(false) }} title="Sandbox recovery"
      icon={<HardDrive className="h-4 w-4" />} isMobile={isMobile}>
      <div className="space-y-4 text-sm">
        <p>Recovery keeps your existing sandbox but may restore a backup, so the newest writes are not guaranteed. Replacement is a last resort.</p>
        {condition && <p role="status">Sandbox state: {condition.state}.</p>}
        {unrecoverable && <>
          <p>Daytona currently reports that automatic recovery is unavailable. Keep this sandbox and ask an admin or Daytona support to investigate recovery or an existing backup first.</p>
          <p>Only replace it if you accept starting from the remote repository, or an empty project for local chats. Local files and unpushed work will not be carried over. Your conversation is kept. The old sandbox will not be deleted by this action, but its existing retention policy still applies.</p>
          <label className="flex items-start gap-2"><input type="checkbox" checked={confirmed} disabled={pending}
            onChange={(event) => setConfirmed(event.target.checked)} />I understand that local files and unpushed work will not be carried over.</label>
        </>}
        {pendingAction === "recover" && <p role="status">Recovering the existing sandbox and checking storage…</p>}
        {pendingAction === "replace" && <p role="status">Preparing the replacement sandbox. This can take several minutes…</p>}
        {condition?.state === "error" && condition.recoverable === null && <p>Daytona has not reported recoverability. Check again, retry the turn, or ask an admin to investigate.</p>}
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}
        <div className="flex flex-wrap justify-end gap-3">
          <button type="button" disabled={pending} onClick={() => setOpen(false)}
            className={cn("rounded-md hover:bg-accent transition-colors disabled:opacity-50", isMobile ? "px-4 py-2.5 text-base" : "px-3 py-1.5 text-sm")}>Close</button>
          <button type="button" disabled={pending} onClick={() => { void request() }}
            className={cn("rounded-md border border-border hover:bg-accent transition-colors disabled:opacity-50", isMobile ? "px-4 py-2.5 text-base" : "px-3 py-1.5 text-sm")}>{pendingAction === "check" ? "Checking…" : "Check again"}</button>
          {condition && (condition.state !== "error" || condition.recoverable === true) && <DialogActionButton disabled={pending} loading={pendingAction === "recover"} isMobile={isMobile}
            onClick={() => { void request("recover") }}>{pendingAction === "recover" ? "Recovering…" : "Recover existing sandbox"}</DialogActionButton>}
          {unrecoverable && <DialogActionButton disabled={pending || !confirmed} loading={pendingAction === "replace"} isMobile={isMobile} variant="destructive"
            onClick={() => { void request("replace") }}>{pendingAction === "replace" ? "Replacing…" : "Replace sandbox"}</DialogActionButton>}
        </div>
      </div>
    </BaseDialog>
  </>
}
