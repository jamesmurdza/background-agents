"use client"

import { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { AlertTriangle } from "lucide-react"
import type { Chat } from "@/lib/types"
import type { SandboxStorageCapacity } from "@/lib/sandbox-storage"
import { queryKeys } from "@/lib/query/keys"
import { sandboxStorageWarning, STORAGE_POLL_INTERVAL_MS } from "@/lib/sandbox-storage-warning"
import { SandboxCleanupButton } from "./SandboxCleanupButton"

interface StorageResponse {
  sandboxId: string
  capacity: SandboxStorageCapacity | null
}

export function SandboxStorageWarning({ chat, sandboxId, isMobile, isAdmin, onOpenResources, onStopAgent }: {
  chat: Chat
  sandboxId: string
  isMobile?: boolean
  isAdmin?: boolean
  onOpenResources?: () => void
  onStopAgent?: () => void
}) {
  const [cleanupOpen, setCleanupOpen] = useState(false)
  const queryClient = useQueryClient()
  const queryKey = queryKeys.sandbox.storage(chat.id, sandboxId)
  const monitoring = chat.status === "ready" || chat.status === "running"
  const storage = useQuery({
    queryKey,
    queryFn: async ({ signal }): Promise<StorageResponse> => {
      const response = await fetch(
        `/api/chats/${encodeURIComponent(chat.id)}/sandbox/storage?sandboxId=${encodeURIComponent(sandboxId)}`,
        { signal },
      )
      if (!response.ok) throw new Error("Could not check sandbox storage")
      return response.json()
    },
    enabled: !cleanupOpen && monitoring,
    staleTime: STORAGE_POLL_INTERVAL_MS,
    // Toolbox requests count as activity. Only running agents need repeated
    // checks; an idle sandbox must still be able to auto-stop.
    refetchInterval: !cleanupOpen && chat.status === "running" ? STORAGE_POLL_INTERVAL_MS : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: false,
  })
  const warning = !monitoring ? null : sandboxStorageWarning(
    storage.data?.sandboxId === sandboxId ? storage.data.capacity : null,
  )
  // Keep the cleanup dialog mounted until the user has read its result,
  // including when a capacity refresh arrives during cleanup.
  if (!warning && !cleanupOpen) return null
  const busy = chat.status === "running" || chat.status === "creating" ||
    !!chat.backgroundSessionId || !!chat.pendingSend || !!chat.stopPending

  return (
    <div data-testid="sandbox-storage-warning"
      className="mx-4 mt-3 flex shrink-0 items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-foreground">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
      <div className="min-w-0 flex-1 space-y-1">
        <p role="status">{warning
          ? `Sandbox disk is ${warning.usedPercent}% full (${warning.availableMiB} MiB free). Free space soon to avoid interrupting your agent.`
          : "Sandbox storage has been checked."}</p>
        {storage.isError && <p role="status" className="text-muted-foreground">Could not refresh usage. Showing the last known disk usage; try Refresh usage again.</p>}
        <p className="text-muted-foreground">
          {busy ? "Stop the agent before cleaning caches or increasing resources." : !isAdmin ? "An admin can increase storage if cleanup is not enough." : null}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          {chat.status === "running" && onStopAgent && (
            <button type="button" disabled={!!chat.stopPending} onClick={onStopAgent}
              className="cursor-pointer underline underline-offset-2 disabled:opacity-70">
              {chat.stopPending ? "Stopping…" : "Stop agent"}
            </button>
          )}
          <SandboxCleanupButton chatId={chat.id} sandboxId={sandboxId} isMobile={isMobile}
            disabled={busy} onOpenChange={(open) => {
              setCleanupOpen(open)
              // A pre-cleanup read must not replace the verified cleanup result.
              if (open) void queryClient.cancelQueries({ queryKey })
            }}
            onCleaned={(capacity) => queryClient.setQueryData<StorageResponse>(queryKey, { sandboxId, capacity })} />
          <button type="button" disabled={storage.isFetching} onClick={() => { void storage.refetch() }}
            className="cursor-pointer underline underline-offset-2 disabled:opacity-70">
            {storage.isFetching ? "Checking…" : "Refresh usage"}
          </button>
          {isAdmin && onOpenResources && (
            <button type="button" disabled={busy} onClick={onOpenResources}
              className="cursor-pointer underline underline-offset-2 disabled:opacity-70">
              Increase resources
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
