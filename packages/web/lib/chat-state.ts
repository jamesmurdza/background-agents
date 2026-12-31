// Pure state transforms for chat sync.
//
// Extracted from useChatWithSync (the 1k-line orchestrator hook). These
// functions contain no React, no I/O, and no closures — they are the
// shadow-copy merge, the draft→real migration, the status-transition diff, and
// the message-queue operations that previously lived inline in the hook. Pulling
// them out makes the trickiest bits of the sync logic unit-testable and removes
// the duplicated, error-prone glue (e.g. the four near-identical migration
// blocks) from the hook body.

import type { Chat, ChatStatus, PendingFile, QueuedMessage } from "@/lib/types"
import type { PreviewState } from "@/lib/storage"

/**
 * Prefix for the client-only id a chat carries before it is written to the
 * database. A draft chat exists in the browser only, so no server route can
 * resolve its id — callers must check `isDraftChatId` before hitting the API.
 */
export const DRAFT_CHAT_ID_PREFIX = "draft-"

/** True for a chat that lives only in the browser (no database row yet). */
export function isDraftChatId(chatId: string | null | undefined): boolean {
  return chatId?.startsWith(DRAFT_CHAT_ID_PREFIX) ?? false
}

/**
 * Client-only chat fields. Queue entries are this tab's prompts that are still
 * being saved to the server; once saved, the server queue is the only copy.
 * Keyed by chat id.
 */
export interface LocalChatState {
  previewStates: Record<string, PreviewState>
  queuedMessages: Record<string, Chat["queuedMessages"]>
  drafts: Record<string, string>
  /** Attachments that go with the draft. Not kept across a reload. */
  draftFiles: Record<string, PendingFile[]>
}

/**
 * Layer device-only preview state and prompts still being saved on top of
 * server chats. Never hide a server queue behind stale local state.
 */
export function mergeLocalState(serverChats: Chat[], local: LocalChatState): Chat[] {
  return serverChats.map((chat) => {
    const previewState = local.previewStates[chat.id]
    const messages = new Set(chat.messages.map((message) => message.id))
    const localQueue = local.queuedMessages[chat.id] ?? []
    const serverQueue = (chat.queuedMessages ?? [])
      .filter((item) => !item.userMessageId || !messages.has(item.userMessageId))
      .map((item) => {
        const pending = localQueue.find((entry) => entry.id === item.clientId || entry.id === item.id)
        return { ...item, sendImmediately: item.sendImmediately || pending?.sendImmediately }
      })
    const importedIds = new Set(serverQueue.map((item) => item.clientId))
    const savingQueue = localQueue
      .filter((item) => !importedIds.has(item.id) && !serverQueue.some((row) => row.id === item.id) && (!item.userMessageId || !messages.has(item.userMessageId)))
      .map((item) => ({ ...item, pendingSync: true }))
    return {
      ...chat,
      previewItems: previewState?.items,
      activePreviewIndex: previewState?.activeIndex,
      previewPaneHidden: previewState?.hidden,
      queuedMessages: [...serverQueue, ...savingQueue],
    }
  })
}

/** Waiting work is not active while a failure or pause blocks it. */
export function hasActiveQueue(chat: Pick<Chat, "status" | "queuePaused" | "queuedMessages"> | null | undefined): boolean {
  return !!chat && ["ready", "creating", "running"].includes(chat.status) && !chat.queuePaused &&
    !!chat.queuedMessages?.some((item) => !item.lastError)
}

/** Presentation only: the server still claims every queued prompt. */
export function getPendingSubmission(chat: Chat): QueuedMessage | undefined {
  if (chat.queuePaused || chat.status === "error" || chat.status === "disconnected") return undefined
  const first = chat.queuedMessages?.[0]
  if (!first || first.lastError) return undefined
  if (first.status === "dispatching" || first.sendImmediately ||
      (chat.status === "ready" && !chat.backgroundSessionId)) return first
  return undefined
}

/**
 * Move all local-only state for a chat from one id to another. Used when a draft
 * chat is materialized into a real chat and its draft id changes to the server
 * id. Replaces four near-identical inline blocks in the hook.
 */
export function migrateLocalChatState(
  prev: LocalChatState,
  fromId: string,
  toId: string
): LocalChatState {
  const previewStates = { ...prev.previewStates }
  const queuedMessages = { ...prev.queuedMessages }
  const drafts = { ...prev.drafts }
  const draftFiles = { ...prev.draftFiles }

  if (previewStates[fromId]) {
    previewStates[toId] = previewStates[fromId]
    delete previewStates[fromId]
  }
  if (queuedMessages[fromId]) {
    queuedMessages[toId] = queuedMessages[fromId]
    delete queuedMessages[fromId]
  }
  if (drafts[fromId]) {
    drafts[toId] = drafts[fromId]
    delete drafts[fromId]
  }
  if (draftFiles[fromId]) {
    draftFiles[toId] = draftFiles[fromId]
    delete draftFiles[fromId]
  }

  return { previewStates, queuedMessages, drafts, draftFiles }
}

/**
 * Diff the previous per-chat statuses against the current chats to find chats
 * that just finished running (running → non-running) while not being the
 * currently-open chat — these become "unseen" (badged in the sidebar).
 *
 * Returns the ids that newly became unseen plus the next status map to store
 * (which only contains current chats, so stale ids are pruned). Pure: callers
 * own the prevStatuses storage.
 */
export function computeUnseenTransitions(
  chats: Chat[],
  prevStatuses: Map<string, ChatStatus>,
  currentChatId: string | null
): { newlyUnseen: string[]; nextStatuses: Map<string, ChatStatus> } {
  const nextStatuses = new Map<string, ChatStatus>()
  const newlyUnseen: string[] = []

  for (const chat of chats) {
    const prevStatus = prevStatuses.get(chat.id)
    if (prevStatus === "running" && chat.status !== "running" && chat.id !== currentChatId) {
      newlyUnseen.push(chat.id)
    }
    nextStatuses.set(chat.id, chat.status)
  }

  return { newlyUnseen, nextStatuses }
}

// =============================================================================
// Drafts
// =============================================================================

/**
 * Set or clear a per-chat draft. An empty/undefined draft removes the entry
 * rather than storing a blank string.
 */
export function upsertDraft(
  drafts: Record<string, string>,
  chatId: string,
  draft: string | undefined
): Record<string, string> {
  const next = { ...drafts }
  if (!draft) {
    delete next[chatId]
  } else {
    next[chatId] = draft
  }
  return next
}

// =============================================================================
// Removal & selection
// =============================================================================

/**
 * Drop all local-only state for the given chat ids (counterpart to
 * migrateLocalChatState). Used when chats are deleted.
 */
export function removeLocalChatStateFor(prev: LocalChatState, ids: string[]): LocalChatState {
  const next: LocalChatState = {
    previewStates: { ...prev.previewStates },
    queuedMessages: { ...prev.queuedMessages },
    drafts: { ...prev.drafts },
    draftFiles: { ...prev.draftFiles },
  }
  for (const id of ids) {
    delete next.previewStates[id]
    delete next.queuedMessages[id]
    delete next.drafts[id]
    delete next.draftFiles[id]
  }
  return next
}

/**
 * Fallback selection after a deletion: the first chat that isn't being deleted,
 * or null. (The richer tree-aware selection lives in chat-tree.ts; this is the
 * default used when no tree-order resolver is supplied.)
 */
export function selectFallbackNextChatId(chats: Chat[], deletedIds: string[]): string | null {
  const deleted = new Set(deletedIds)
  const remaining = chats.filter((c) => !deleted.has(c.id))
  return remaining[0]?.id ?? null
}

// =============================================================================
// Preview state
// =============================================================================

/**
 * Compute the next preview state for a chat from a partial update merged onto
 * the current state. Returns undefined (i.e. "clear it") when the update
 * explicitly sets all three preview fields to undefined.
 *
 * Note: callers should first check whether any preview key is *present* in the
 * update before calling — a fully-absent update means "don't touch preview
 * state", which is distinct from the all-undefined "clear" case handled here.
 */
export function computeNextPreviewState(
  currentState: PreviewState | undefined,
  updates: Pick<Partial<Chat>, "previewItems" | "activePreviewIndex" | "previewPaneHidden">
): PreviewState | undefined {
  const { previewItems, activePreviewIndex, previewPaneHidden } = updates
  if (previewItems === undefined && activePreviewIndex === undefined && previewPaneHidden === undefined) {
    return undefined
  }
  return {
    items: previewItems ?? currentState?.items ?? [],
    activeIndex: activePreviewIndex ?? currentState?.activeIndex ?? 0,
    hidden: previewPaneHidden ?? currentState?.hidden,
  }
}
