"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import type { QueryClient } from "@tanstack/react-query"
import { NEW_REPOSITORY, type Chat } from "@/lib/types"
import { materializeDraftChat, ensureSandboxForChat } from "@/lib/sandbox-client"
import type { DraftChatConfig } from "@/lib/storage"

/** How long to wait after the user settles on a repo+branch before eagerly
 * provisioning a sandbox/working branch for it. Debounced so browsing the
 * repo picker doesn't fire a sandbox create per keystroke/hover. */
const EAGER_PROVISION_DEBOUNCE_MS = 1500

interface UseRepoSelectHandlerOptions {
  displayCurrentChat: Chat | null
  isDraftMode: boolean
  updateDraftChatConfig: (updates: Partial<Omit<DraftChatConfig, "id">>) => void
  updateChatRepo: (chatId: string, repo: string, baseBranch: string) => void
  /** Promote a draft chat to a real DB-backed chat. Used to eagerly materialize
   * the draft (and its sandbox/working branch) once repo+branch are picked,
   * so branch-dependent commands (/merge, /rebase, /pr) don't have to wait
   * for the first message to be sent. */
  materializeDraft: (
    draftId: string,
    options?: { status?: Chat["status"] }
  ) => Promise<{ id: string } | null>
  queryClient: QueryClient
  draftChatConfig: DraftChatConfig | null | undefined
}

interface UseRepoSelectHandlerResult {
  /** Transient error toast text (e.g. setup-remote failure). Auto-dismisses after 5s. */
  errorBanner: string | null
  /**
   * Repo selection handler. For draft chats it just updates the draft config.
   * For real chats whose sandbox already exists without a repo, it sets up the
   * remote (pushing the working branch) before recording the repo on the chat.
   */
  handleRepoSelect: (repo: string, branch: string) => Promise<void>
}

/**
 * Owns the "select a repo for the current chat" flow and the transient error
 * toast it can surface when remote setup fails. Extracted from HomePageContent
 * to keep the page component focused on composition.
 */
export function useRepoSelectHandler({
  displayCurrentChat,
  isDraftMode,
  updateDraftChatConfig,
  updateChatRepo,
  materializeDraft,
  queryClient,
  draftChatConfig,
}: UseRepoSelectHandlerOptions): UseRepoSelectHandlerResult {
  // Transient error toast (e.g. setup-remote failure). Auto-dismisses after 5s.
  const [errorBanner, setErrorBanner] = useState<string | null>(null)

  useEffect(() => {
    if (!errorBanner) return
    const id = setTimeout(() => setErrorBanner(null), 5000)
    return () => clearTimeout(id)
  }, [errorBanner])

  // Debounce for eager provisioning: only fire once the user has settled on
  // a repo+branch pair (not on every keystroke/hover while browsing the
  // picker). The ref holds the latest selection so a stale timer can bail
  // out if the user picked something else before it fires.
  const eagerProvisionTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const latestSelection = useRef<{ draftId: string; repo: string; branch: string } | null>(null)

  useEffect(() => {
    return () => {
      if (eagerProvisionTimer.current) clearTimeout(eagerProvisionTimer.current)
    }
  }, [])

  const handleRepoSelect = useCallback(
    async (repo: string, branch: string) => {
      if (!displayCurrentChat) return

      // For draft chats, update the draft config, then eagerly provision a
      // sandbox/working branch so branch-dependent commands (/merge,
      // /rebase, /pr) become available without waiting for the first
      // message to be sent. Skip for the "create a new repository" flow and
      // partial selections (no branch chosen yet) — there's nothing to
      // provision against.
      if (isDraftMode) {
        updateDraftChatConfig({ repo, baseBranch: branch })

        if (eagerProvisionTimer.current) clearTimeout(eagerProvisionTimer.current)
        if (!repo || !branch || repo === NEW_REPOSITORY) {
          latestSelection.current = null
          return
        }

        const draftId = displayCurrentChat.id
        latestSelection.current = { draftId, repo, branch }

        eagerProvisionTimer.current = setTimeout(() => {
          const selection = latestSelection.current
          eagerProvisionTimer.current = null
          if (!selection || selection.draftId !== draftId || selection.repo !== repo || selection.branch !== branch) {
            // Superseded by a later selection before the debounce settled.
            return
          }
          void (async () => {
            const chatId = await materializeDraftChat(
              draftId,
              materializeDraft,
              {
                environmentVariables: draftChatConfig?.pendingEnvironmentVariables,
                clearPending: () => updateDraftChatConfig({ pendingEnvironmentVariables: undefined }),
              },
              {
                servers: draftChatConfig?.pendingMcpServers,
                clearPending: () => updateDraftChatConfig({ pendingMcpServers: undefined }),
              }
            )
            if (!chatId) {
              setErrorBanner(`Couldn't prepare ${repo} — try sending a message to retry.`)
              return
            }
            // Fire-and-forget: boots the sandbox, checks out the working
            // branch, and patches sandboxId/branch into the chat query
            // cache once ready (see lib/sandbox-client.ts). The composer is
            // already locked against sending while chat.status === "creating"
            // (see useChatComposer.ts's canSend gate), so there's no race
            // with the user sending a message mid-provisioning.
            const ensured = await ensureSandboxForChat(chatId, queryClient)
            if (!ensured) {
              setErrorBanner(`Couldn't prepare ${repo} — try sending a message to retry.`)
            }
          })()
        }, EAGER_PROVISION_DEBOUNCE_MS)

        return
      }

      // For real chats - if sandbox exists, we need to set up the remote and push
      if (displayCurrentChat.sandboxId && displayCurrentChat.repo === NEW_REPOSITORY) {
        try {
          const response = await fetch("/api/git/setup-remote", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              sandboxId: displayCurrentChat.sandboxId,
              repoFullName: repo,
              branch: displayCurrentChat.branch,
            }),
          })

          if (!response.ok) {
            const errJson = await response.json().catch(() => ({}))
            const detail =
              typeof errJson?.error === "string" ? errJson.error : `HTTP ${response.status}`
            console.error("Failed to set up remote:", errJson)
            setErrorBanner(`Couldn't set up remote for ${repo}: ${detail}`)
            return
          }
        } catch (error) {
          const detail = error instanceof Error ? error.message : "Unknown error"
          console.error("Failed to set up remote:", error)
          setErrorBanner(`Couldn't set up remote for ${repo}: ${detail}`)
          return
        }
      }

      updateChatRepo(displayCurrentChat.id, repo, branch)
    },
    [displayCurrentChat, isDraftMode, updateDraftChatConfig, updateChatRepo, materializeDraft, queryClient, draftChatConfig]
  )

  return { errorBanner, handleRepoSelect }
}
