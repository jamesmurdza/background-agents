/**
 * LocalStorage utilities for Simple Chat
 *
 * Only device-specific state is stored here:
 * - currentChatId, previewItems, drafts
 * - unseenChatIds
 *
 * Server data (chats, messages, settings) is managed by TanStack Query.
 */

import type { Chat, Settings } from "./types"
import type { GmailToolPolicy } from "@background-agents/mcp/gmail/policy"
import type { GoogleDriveToolPolicy } from "@background-agents/mcp/google-drive/policy"
import type { GoogleContactsToolPolicy } from "@background-agents/mcp/google-contacts/policy"

// =============================================================================
// Storage Keys
// =============================================================================

const LOCAL_STATE_KEY = "simple-chat-local"
const UNSEEN_KEY = "simple-chat-unseen-completions"

// =============================================================================
// Types
// =============================================================================

/**
 * Configuration for a draft chat (not yet created in database)
 */
export interface DraftChatConfig {
  id: string // draft-{nanoid} - used for local keying only
  repo: string
  baseBranch: string
  agent: string | null
  model: string | null
  planMode?: boolean
  /**
   * Chat-level env vars staged while the chat is still a draft (no DB row to
   * write them to yet). Applied via PATCH /api/chats/[chatId]/env right after
   * the draft materializes into a real chat — see applyPendingEnvVars in
   * lib/sandbox-client.ts — then cleared.
   */
  pendingEnvironmentVariables?: Record<string, string>
  /**
   * MCP servers staged while the chat is still a draft (no DB row to attach
   * them to yet). Applied via POST `/api/chats/[chatId]/mcp-servers/[attachPath]`
   * right after the draft materializes into a real chat — see
   * `applyPendingMcpServers` in lib/sandbox-client.ts — then cleared. Mirrors
   * `pendingEnvironmentVariables` above.
   */
  pendingMcpServers?: PendingMcpServer[]
  /**
   * Admin-only initial sandbox resources (RAM/disk, in GB) staged while the
   * chat is still a draft (no sandbox to resize yet). Applied as part of the
   * sandbox-creation request once the draft materializes — see
   * `ensureSandboxForChat` in lib/sandbox-client.ts — then cleared. Mirrors
   * `pendingEnvironmentVariables` above, but has no API route of its own:
   * unlike env vars, resources only matter once, at creation time.
   */
  pendingResources?: { memory?: number; disk?: number }
}

/**
 * A single MCP server staged on a draft chat, pending materialization.
 * Applying it is a POST to `/mcp-servers/{attachPath}` on the real chat.
 */
export interface PendingMcpServer {
  slug: string
  name: string
  iconUrl: string | null
  attachPath: string
  toolPolicy?: GmailToolPolicy | GoogleDriveToolPolicy | GoogleContactsToolPolicy
}

/** Preview state for a chat */
export interface PreviewState {
  items: Chat["previewItems"]
  activeIndex: number
  hidden?: boolean
}

/**
 * Device-specific state that stays in localStorage (NOT synced to server)
 */
export interface LocalState {
  currentChatId: string | null
  previewStates: Record<string, PreviewState>
  drafts: Record<string, string>
  draftChatConfig?: DraftChatConfig
}

// =============================================================================
// Defaults
// =============================================================================

export const DEFAULT_SETTINGS: Settings = {
  defaultAgent: null,
  defaultModel: null,
  theme: "system",
  enablePrepushHooks: false,
  defaultPrDescriptionType: "short",
  notifyOnAgentFinished: true,
  notifyOnAgentCommitted: true,
  elizaEnabled: false,
  notificationSound: true,
  emailScheduledRuns: "failures",
  showCommandPaletteButton: false,
  maxAgentRunMinutes: null,
}

const DEFAULT_LOCAL_STATE: LocalState = {
  currentChatId: null,
  previewStates: {},
  drafts: {},
}

// =============================================================================
// localStorage helpers (SSR-safe, parse/serialize once)
// =============================================================================

/**
 * Read and JSON-parse a localStorage value. Returns `fallback` when running on
 * the server, when the key is missing, or when the stored value fails to parse.
 */
export function readJSON<T>(key: string, fallback: T, label: string): T {
  if (typeof window === "undefined") return fallback
  try {
    const stored = localStorage.getItem(key)
    if (!stored) return fallback
    return JSON.parse(stored) as T
  } catch (error) {
    console.error(`Failed to load ${label}:`, error)
    return fallback
  }
}

/**
 * JSON-serialize and write a value to localStorage. No-ops on the server and
 * swallows quota/serialization errors after logging them.
 */
export function writeJSON(key: string, value: unknown, label: string): void {
  if (typeof window === "undefined") return
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch (error) {
    console.error(`Failed to save ${label}:`, error)
  }
}

// =============================================================================
// Local State (Device-Specific)
// =============================================================================

export function loadLocalState(): LocalState {
  return {
    ...DEFAULT_LOCAL_STATE,
    ...readJSON<LocalState>(LOCAL_STATE_KEY, DEFAULT_LOCAL_STATE, "local state"),
  }
}

function saveLocalState(state: LocalState): void {
  writeJSON(LOCAL_STATE_KEY, state, "local state")
}

/**
 * Load local state, apply a transformation, and save the result.
 * Centralizes the load → mutate → save pattern used by every setter below.
 */
function updateLocalState(updater: (state: LocalState) => LocalState): void {
  saveLocalState(updater(loadLocalState()))
}

/**
 * Update a single keyed entry inside one of the per-chat record fields.
 * Passing `undefined` removes the entry; otherwise it is set.
 */
function updateLocalStateRecord<K extends "previewStates" | "drafts">(
  field: K,
  key: string,
  value: LocalState[K][string] | undefined,
  shouldDelete: (value: LocalState[K][string] | undefined) => boolean = (v) => v === undefined,
): void {
  updateLocalState((state) => {
    const next = { ...state[field] } as LocalState[K]
    if (shouldDelete(value)) {
      delete next[key]
    } else {
      next[key] = value as LocalState[K][string]
    }
    return { ...state, [field]: next }
  })
}

export function setCurrentChatId(chatId: string | null): void {
  updateLocalState((state) => ({ ...state, currentChatId: chatId }))
}

export function setPreviewState(chatId: string, previewState: PreviewState | undefined): void {
  updateLocalStateRecord("previewStates", chatId, previewState)
}

export function setDraft(chatId: string, draft: string | undefined): void {
  updateLocalStateRecord("drafts", chatId, draft, (v) => v === undefined || v === "")
}

export function setDraftChatConfig(config: DraftChatConfig | undefined): void {
  updateLocalState((state) => {
    if (config === undefined) {
      const { draftChatConfig: _, ...rest } = state
      return rest as LocalState
    }
    return { ...state, draftChatConfig: config }
  })
}

export function clearDraftChatConfig(): void {
  setDraftChatConfig(undefined)
}

// Per-chat record fields that live inside LocalState
const CHAT_KEYED_FIELDS = ["previewStates", "drafts"] as const

/**
 * Move a single keyed entry from one id to another inside a record, if present.
 * Returns the (possibly mutated) shallow copy.
 */
function renameKey<T>(record: Record<string, T>, fromId: string, toId: string): Record<string, T> {
  if (!(fromId in record)) return record
  const next = { ...record }
  next[toId] = next[fromId]
  delete next[fromId]
  return next
}

/**
 * Migrate local state from a draft chat ID to a real chat ID
 * Used when materializing a draft into a real database chat
 */
export function migrateDraftToRealChat(draftId: string, realId: string): void {
  updateLocalState((state) => {
    const next: LocalState = { ...state, currentChatId: realId, draftChatConfig: undefined }
    for (const field of CHAT_KEYED_FIELDS) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      next[field] = renameKey(state[field] as Record<string, any>, draftId, realId) as any
    }
    return next
  })
}

export function clearLocalStateForChats(chatIds: string[]): void {
  updateLocalState((state) => {
    const next: LocalState = {
      ...state,
      currentChatId: chatIds.includes(state.currentChatId ?? "") ? null : state.currentChatId,
    }
    for (const field of CHAT_KEYED_FIELDS) {
      const copy = { ...state[field] } as Record<string, unknown>
      for (const id of chatIds) delete copy[id]
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      next[field] = copy as any
    }
    return next
  })
}

// =============================================================================
// Unseen Chat IDs (Device-Specific)
// =============================================================================

export function loadUnseenChatIds(): Set<string> {
  return new Set(readJSON<string[]>(UNSEEN_KEY, [], "unseen chat ids"))
}

export function saveUnseenChatIds(ids: Set<string>): void {
  writeJSON(UNSEEN_KEY, [...ids], "unseen chat ids")
}

// =============================================================================
// Utilities
// =============================================================================

export function clearAllStorage(): void {
  if (typeof window === "undefined") return
  try {
    localStorage.removeItem(LOCAL_STATE_KEY)
    localStorage.removeItem(UNSEEN_KEY)
    // Also clear legacy server cache key if it exists
    localStorage.removeItem("simple-chat-cache")
  } catch (error) {
    console.error("Failed to clear storage:", error)
  }
}

export function collectDescendantIds(chats: Chat[], rootId: string): string[] {
  const ids = new Set<string>([rootId])
  let changed = true
  while (changed) {
    changed = false
    for (const chat of chats) {
      if (chat.parentChatId && ids.has(chat.parentChatId) && !ids.has(chat.id)) {
        ids.add(chat.id)
        changed = true
      }
    }
  }
  return Array.from(ids)
}
