"use client"

/**
 * useStreaming - SSE streaming logic for agent responses
 *
 * Handles SSE connection, reconnection, and message updates.
 * Extracted from useChatWithSync for modularity.
 */

import { useCallback, useRef } from "react"
import { useQueryClient } from "@tanstack/react-query"
import type { Chat, Message, SSEUpdateEvent, SSECompleteEvent } from "@/lib/types"
import { useStreamStore } from "@/lib/stores/stream-store"
import { queryKeys } from "@/lib/query"
import { dispatchQueuedPromptApi, fetchChat, toMessageType } from "@/lib/sync/api"
import { notifyCompletion } from "@/lib/notify"
import type { SettingsData } from "@/lib/query/hooks/useSettingsQuery"
import { DEFAULT_SETTINGS } from "@/lib/storage"
import { applyRecoveredChat } from "@/lib/chat-recovery"

const SSE_INITIAL_RETRY_DELAY = 1000
const SSE_MAX_RETRY_DELAY = 30000
const SSE_BACKOFF_MULTIPLIER = 1.5

/**
 * Merge messages, preferring the one with more content.
 */
export { mergeMessages } from "@/lib/merge-messages"
import { mergeMessages } from "@/lib/merge-messages"

interface UseStreamingOptions {
  onConflictStateChange?: ((state: { inRebase: boolean; inMerge: boolean; conflictedFiles: string[] }) => void) | null
  /**
   * Called with one or more file paths the caller should open in the preview
   * panel: a markdown file just written in plan mode, or files the agent
   * explicitly sent via SendUserFile.
   */
  onOpenFilesInPreview?: ((chatId: string, filePaths: string[]) => void) | null
}

export function useStreaming(options: UseStreamingOptions = {}) {
  const queryClient = useQueryClient()
  const onConflictStateChangeRef = useRef(options.onConflictStateChange)
  const onOpenFilesInPreviewRef = useRef(options.onOpenFilesInPreview)
  const streamGenerations = useRef(new Map<string, symbol>())

  // Keep refs updated
  onConflictStateChangeRef.current = options.onConflictStateChange
  onOpenFilesInPreviewRef.current = options.onOpenFilesInPreview

  // Helper to update query cache
  const updateChatsCache = useCallback((updater: (chats: Chat[]) => Chat[]) => {
    queryClient.setQueryData<Chat[]>(queryKeys.chats.list(), (old) => {
      if (!old) {
        console.warn("[SSE] updateChatsCache called but query data is undefined")
        return old
      }
      return updater(old)
    })
  }, [queryClient])

  const wakeQueuedPrompt = useCallback((chatId: string) => {
    // The browser only asks; the server and cron share the same database claim.
    void dispatchQueuedPromptApi(chatId).then(({ status }) => {
      if (status !== "skipped") {
        void queryClient.invalidateQueries({ queryKey: queryKeys.chats.list() })
      }
    }).catch((error) => console.error("Failed to wake queued prompt:", error))
  }, [queryClient])

  // Start streaming for a chat
  const startStreaming = useCallback((
    chatId: string,
    sandboxId: string,
    repoName: string,
    backgroundSessionId: string,
    assistantMessageId: string,
    previewUrlPattern?: string,
    branch?: string | null,
    abortSignal?: AbortSignal,
    planMode?: boolean
  ) => {
    const generation = Symbol()
    streamGenerations.current.set(chatId, generation)
    const streamStore = useStreamStore.getState()
    if (streamStore.isStreaming(chatId)) streamStore.stopStream(chatId)

    streamStore.startStream(chatId, { sandboxId, repoName, backgroundSessionId, assistantMessageId, previewUrlPattern, planMode })

    const isCurrentTurn = () => {
      const params = useStreamStore.getState().getStream(chatId)?.connectionParams
      return streamGenerations.current.get(chatId) === generation &&
        params?.backgroundSessionId === backgroundSessionId && params.assistantMessageId === assistantMessageId
    }

    const connect = (cursor: number = 0) => {
      if (abortSignal?.aborted) {
        if (isCurrentTurn()) streamStore.stopStream(chatId)
        return
      }

      const currentStore = useStreamStore.getState()
      if (!isCurrentTurn()) return

      // IDOR fix: the server now derives sandboxId / backgroundSessionId /
      // previewUrlPattern / repoName from the chat row (which is auth-checked
      // for ownership), so we no longer pass them on the wire. Sending them
      // would only be misleading — they'd be silently ignored.
      const params = new URLSearchParams({ chatId, assistantMessageId })
      if (cursor > 0) params.set("cursor", cursor.toString())

      const eventSource = new EventSource(`/api/agent/stream?${params}`)
      currentStore.updateStream(chatId, { eventSource })
      const isCurrentConnection = () =>
        isCurrentTurn() && useStreamStore.getState().getStream(chatId)?.eventSource === eventSource

      abortSignal?.addEventListener("abort", () => {
        eventSource.close()
        if (isCurrentConnection()) useStreamStore.getState().stopStream(chatId)
      }, { once: true })

      // Dedupe repeated SSE snapshots of the same tool call: one entry per
      // markdown path already opened, one per distinct SendUserFile file set
      // already opened (keyed by its full path list, since one call can send
      // several files at once).
      const openedMarkdownFiles = new Set<string>()
      const openedUserFileCalls = new Set<string>()

      eventSource.addEventListener("update", (event) => {
        if (abortSignal?.aborted || !isCurrentConnection()) return
        try {
          const data: SSEUpdateEvent = JSON.parse(event.data)
          const store = useStreamStore.getState()
          const stream = store.getStream(chatId)
          if (!stream) {
            console.warn("[SSE] Update received but stream was stopped for chat:", chatId)
            return
          }

          store.updateStream(chatId, { cursor: data.cursor, reconnectAttempts: 0 })

          if (onOpenFilesInPreviewRef.current) {
            for (const toolCall of data.toolCalls) {
              const tool = toolCall.tool?.toLowerCase()
              const filePath = (toolCall as { filePath?: string }).filePath
              const filePaths = (toolCall as { filePaths?: string[] }).filePaths

              // In plan mode, a markdown write/edit opens a preview.
              if (
                stream.connectionParams?.planMode &&
                (tool === "write" || tool === "edit") &&
                filePath?.endsWith(".md") &&
                !openedMarkdownFiles.has(filePath)
              ) {
                openedMarkdownFiles.add(filePath)
                onOpenFilesInPreviewRef.current(chatId, [filePath])
              }

              // The agent explicitly sent the user one or more files
              // (SendUserFile) — open them regardless of plan mode, since
              // this is an explicit "show the user this" signal rather than
              // an incidental write.
              if (tool === "senduserfile" && filePaths?.length) {
                const key = filePaths.join("\u0000")
                if (!openedUserFileCalls.has(key)) {
                  openedUserFileCalls.add(key)
                  onOpenFilesInPreviewRef.current(chatId, filePaths)
                }
              }
            }
          }

          updateChatsCache((old) => old.map((c) => {
            if (c.id !== chatId) return c
            const messages = [...c.messages]
            const targetIndex = messages.findIndex((message) => message.id === assistantMessageId && message.role === "assistant")
            if (targetIndex >= 0) {
              messages[targetIndex] = { ...messages[targetIndex], content: data.content, toolCalls: data.toolCalls, contentBlocks: data.contentBlocks }
            }
            return { ...c, messages }
          }))
        } catch (err) {
          console.error("Failed to parse SSE update:", err)
        }
      })

      eventSource.addEventListener("phase", (event) => {
        if (abortSignal?.aborted || !isCurrentConnection()) return
        try {
          const { phase } = JSON.parse(event.data)
          updateChatsCache((old) => old.map((c) => c.id === chatId ? { ...c, turnPhase: { assistantMessageId, phase } } : c))
        } catch {}
      })

      eventSource.addEventListener("complete", async (event) => {
        if (abortSignal?.aborted || !isCurrentConnection()) return
        try {
          const data: SSECompleteEvent = JSON.parse(event.data)
          useStreamStore.getState().stopStream(chatId)

          // A queued turn may already have started. Reconcile against the
          // server rather than assuming this finished turn left the chat ready.
          updateChatsCache((old) => old.map((c) => c.id === chatId ? {
            ...c,
            sessionId: data.sessionId ?? c.sessionId,
            ...(c.activeAssistantMessageId === assistantMessageId && data.status === "error"
              ? { errorCode: data.code ?? "AGENT_ERROR" } : {}),
            uncommittedFilesCount: data.uncommittedFilesCount ?? c.uncommittedFilesCount,
            hasCommits: data.hasCommits ?? c.hasCommits,
          } : c))
          void queryClient.invalidateQueries({ queryKey: queryKeys.chats.list() })

          if (data.status === "completed") wakeQueuedPrompt(chatId)

          // The turn just spent credits. The stream route meters the turn
          // before emitting this event (see app/api/agent/stream/route.ts), so
          // a refetch now returns the post-turn balance — which is what keeps
          // the picker's dot and the composer's low-credit banner honest
          // without polling. Cheap: the settings query is one row.
          queryClient.invalidateQueries({ queryKey: queryKeys.settings.all })

          // Notify about conflict state change
          if (data.conflictState && onConflictStateChangeRef.current) {
            onConflictStateChangeRef.current(data.conflictState)
          }

          // Raise notifications (native OS notification on desktop, in-app toast
          // on web), gated by the user's notification preferences.
          const settings =
            queryClient.getQueryData<SettingsData>(queryKeys.settings.all)?.settings ?? DEFAULT_SETTINGS
          const chatsCache = queryClient.getQueryData<Chat[]>(queryKeys.chats.list())
          const notifyChat = chatsCache?.find((c) => c.id === chatId)

          // "Agent committed changes": the push advanced the remote (gated on
          // the push having happened, not the best-effort commit count).
          const committed = settings.notifyOnAgentCommitted && !!data.push
          // "Agent finished": the turn ended (completed or error).
          const finished = settings.notifyOnAgentFinished

          // Emit a SINGLE notification covering both facts. Firing two separate
          // OS notifications in the same tick makes macOS coalesce them, so the
          // second would silently replace the first.
          if (committed || finished) {
            const repo = notifyChat?.repo
            notifyCompletion({
              chatName: notifyChat?.displayName ?? undefined,
              status: data.status === "error" ? "error" : "completed",
              finished,
              push:
                committed && data.push
                  ? {
                      repo: repo && repo !== "__new__" ? repo : "",
                      branch: data.push.branch,
                      commits: data.push.commits,
                      commitSha: data.push.commitSha,
                    }
                  : undefined,
              chatId,
              sound: settings.notificationSound,
            })
          }

          // Fetch any new messages created by the backend (delta sync). A
          // failed reply carries its saved error, so reload it too.
          try {
            const chatData = await fetchChat(chatId, data.status === "error" ? undefined : { afterMessageId: assistantMessageId })
            if (streamGenerations.current.get(chatId) !== generation) return
            const incomingMessages = chatData.messages.map(toMessageType)
            updateChatsCache((old) =>
              old.map((c) => {
                if (c.id !== chatId || chatData.updatedAt < c.updatedAt) return c
                return { ...c, messages: mergeMessages(c.messages, incomingMessages), uncommittedFilesCount: chatData.uncommittedFilesCount, hasCommits: chatData.hasCommits }
              })
            )
          } catch (fetchErr) {
            console.error("Failed to fetch new messages after stream complete:", fetchErr)
          }
        } catch (err) {
          console.error("Failed to parse SSE complete:", err)
        }
      })

      eventSource.addEventListener("heartbeat", (event) => {
        if (abortSignal?.aborted || !isCurrentConnection()) return
        try {
          const data = JSON.parse(event.data)
          const store = useStreamStore.getState()
          if (store.isStreaming(chatId)) {
            store.updateStream(chatId, { cursor: data.cursor, reconnectAttempts: 0 })
          }
        } catch {}
      })

      eventSource.addEventListener("error", (event) => {
        if (abortSignal?.aborted || !isCurrentConnection()) return
        try {
          const data = JSON.parse((event as MessageEvent).data)
          useStreamStore.getState().stopStream(chatId)
          // This frame means the SSE stream itself failed (the route's poll loop
          // threw), not that the agent returned an error. The agent may still be
          // running in the background, so surface "disconnected" → Reload (refresh
          // chat history) rather than "error" → Retry (resend the message).
          updateChatsCache((old) => old.map((c) =>
            c.id === chatId ? { ...c, status: "disconnected", backgroundSessionId: undefined, errorMessage: data.error || "Connection to the agent was lost." } : c
          ))
        } catch {}
      })

      eventSource.onerror = async () => {
        if (abortSignal?.aborted || !isCurrentConnection()) return
        eventSource.close()
        const store = useStreamStore.getState()
        const stream = store.getStream(chatId)
        if (!stream || !isCurrentConnection()) return

        const failures = (stream.reconnectAttempts || 0) + 1
        store.updateStream(chatId, { reconnectAttempts: failures, eventSource: null })

        // Check if still streaming (user might have stopped)
        if (!useStreamStore.getState().isStreaming(chatId)) return

        // Check backend status IMMEDIATELY on SSE failure (no delay first)
        // This catches the case where agent finished right as we tried to connect
        try {
          const res = await fetch(`/api/chats/${chatId}?statusOnly=true`)
          if (!res.ok) throw new Error(`Status check failed: ${res.status}`)
          const backendState = await res.json()

          if (!isCurrentTurn()) return
          if (backendState.status === "running" && backendState.backgroundSessionId === backgroundSessionId) {
            // Agent still running - apply backoff then reconnect
            const delay = Math.min(
              SSE_INITIAL_RETRY_DELAY * Math.pow(SSE_BACKOFF_MULTIPLIER, failures - 1),
              SSE_MAX_RETRY_DELAY
            )
            await new Promise((r) => setTimeout(r, delay))

            if (isCurrentTurn()) {
              connect(stream.cursor)
            }
          } else {
            // Another tab or cron may have finalized this turn. Reconcile the
            // message body too, not just the chat status: this connection may
            // have closed before receiving its final update/complete event.
            // A queued turn may already be running by the time we get here.
            if (!isCurrentTurn()) return
            useStreamStore.getState().stopStream(chatId)
            const observed = queryClient.getQueryData<Chat[]>(queryKeys.chats.list())?.find((chat) => chat.id === chatId)
            const latestChat = await fetchChat(chatId)
            if (!observed || streamGenerations.current.get(chatId) !== generation) return
            updateChatsCache((old) => old.map((c) => c.id === chatId ? applyRecoveredChat(c, latestChat, observed) : c))
            if (latestChat.status === "ready") wakeQueuedPrompt(chatId)
          }
        } catch (err) {
          // Fetch failed (network still down) - apply backoff then retry
          console.warn(`[useStreaming] Backend status check failed for chat ${chatId}:`, err)
          const delay = Math.min(
            SSE_INITIAL_RETRY_DELAY * Math.pow(SSE_BACKOFF_MULTIPLIER, failures - 1),
            SSE_MAX_RETRY_DELAY
          )
          await new Promise((r) => setTimeout(r, delay))

          if (isCurrentTurn()) {
            connect(stream.cursor)
          }
        }
      }
    }

    connect()
  }, [updateChatsCache, wakeQueuedPrompt])

  return {
    startStreaming,
    updateChatsCache,
    mergeMessages,
  }
}
