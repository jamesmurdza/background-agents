/**
 * Types for Simple Chat
 * Re-exports shared types from @background-agents/common
 */

// Re-export shared types
export type {
  ContentBlock,
  ToolCall,
} from "@background-agents/common"

import type { ContentBlock } from "@background-agents/common"
import type { ChatScheduledJobRun } from "@/lib/scheduled-jobs/types"

// Re-export agent types
export type { Agent, ModelOption, CustomEndpoint, CustomEndpointType } from "@background-agents/common"
export {
  ALL_AGENTS,
  agentModels,
  agentLabels,
  agentSupportsPlanMode,
  getDefaultModelForAgent,
  getFreeModelForAgent,
  resolveModelForAgent,
  resolveChatModel,
  resolveAgent,
  resolveAgentAndModel,
  getAgentModels,
  getModelLabel,
  hasCredentialsForModel,
  sharedClaudePoolEligible,
  sharedPoolProviderForModel,
  formatTokenRate,
  agentHasFreeUsage,
  agentSharedPoolExhausted,
  agentUsesSharedPool,
  agentIsReady,
} from "@background-agents/common"

// =============================================================================
// Environment Variables
// =============================================================================

/** A single environment variable entry (for UI display) */
export interface EnvVar {
  id: string
  key: string
  value: string
}

/** Environment variables for chat and repository levels (for UI state) */
export interface EnvironmentVariables {
  chat: EnvVar[]
  repository: EnvVar[]
}

// =============================================================================
// Messages
// =============================================================================

/** Message type for distinguishing system messages from regular chat */
export type MessageType = "chat" | "git-operation" | "error"

/** Action types for git-operation messages */
export type MessageAction = "force-push" | "view-pr" | "view-branch" | "rebase"

/** Metadata for git-operation messages */
export interface MessageMetadata {
  reasoningEffort?: string
  /** Confirmed execution outcome, persisted by the server finalizer. */
  turnFinalization?: {
    state: string
    executionStopped: boolean
    assistantMessageId: string
    backgroundSessionId: string
    reason: string
    code?: string
  }
  /** Action hint for rendering clickable links */
  action?: MessageAction
  /** PR URL for view-pr action */
  prUrl?: string
  /** PR number for view-pr action */
  prNumber?: number
}

export interface Message {
  id: string
  role: "user" | "assistant"
  content: string
  timestamp: number
  /** Which agent produced this message */
  agent?: string
  /** Which model produced this message */
  model?: string
  /** Type of message - defaults to "chat" for regular messages */
  messageType?: MessageType
  /** For git-operation messages, whether this is an error */
  isError?: boolean
  /** Tool calls made by the assistant */
  toolCalls?: Array<{
    tool: string
    summary: string
    fullSummary?: string
    output?: string
  }>
  /** Ordered content blocks (text and tool calls interleaved) */
  contentBlocks?: ContentBlock[]
  /** Files uploaded with this message (for user messages) */
  uploadedFiles?: string[]
  /** For git-operation merge messages: the branch the link should point at on GitHub. */
  linkBranch?: string
  /** Flexible metadata for actions, links, etc. */
  metadata?: MessageMetadata
  /** True for messages carried over from a parent chat when this chat was
   *  branched. They're shown read-only for context and aren't persisted on
   *  this chat. */
  inherited?: boolean
}

// Special value for new repository (local git repo, no GitHub)
export const NEW_REPOSITORY = "__new__"

/** A repo string that maps to a real GitHub repo (not a draft / new-repo chat). */
export function isRealRepo(repo: string | undefined | null): repo is string {
  return !!repo && repo !== NEW_REPOSITORY
}

// =============================================================================
// Skills
// =============================================================================

export interface Skill {
  id: string
  repo: string
  publisher: string
  name: string
  fullHandle: string
  url: string | null
  createdAt: number
  updatedAt: number
}

export interface SkillSearchResult {
  publisher: string
  name: string
  fullHandle: string
  description: string
  url: string
}


export interface Chat {
  id: string

  // Repo config (set when chat created, IMMUTABLE after first message)
  repo: string           // "owner/repo" or NEW_REPOSITORY for local repo
  baseBranch: string     // "main" - what we branched FROM (ignored for NEW_REPOSITORY)

  // Created on first message
  branch: string | null         // "swift-lunar-abc1" - the NEW branch we created
  sandboxId: string | null      // Daytona sandbox ID
  sessionId: string | null      // Agent session ID for conversation continuity
  previewUrlPattern?: string    // URL pattern for dev server previews

  // Active execution (for recovery after page refresh)
  backgroundSessionId?: string  // Set when agent starts, cleared on completion
  activeAssistantMessageId?: string  // Message owned by the active execution
  stopPending?: boolean // Local Stop confirmation is still in progress
  /** Client-only: what the server is doing after this turn's last output, until it releases the turn. */
  turnPhase?: { assistantMessageId: string; phase: TurnPhase }

  // Agent config (per-chat, can be changed)
  agent?: string        // "claude-code" | "opencode" | "codex" | etc.
  model?: string        // Model ID for the agent
  planModeEnabled?: boolean  // Whether plan mode is enabled for this chat

  // Chat data
  messages: Message[]
  /** Server-side message count (used when messages aren't loaded yet) */
  messageCount?: number
  lastMessageId?: string | null
  /** Server time (`syncedAt`) of the last message read merged into `messages`; enables `changedSince` deltas. Client-only. */
  messagesSyncedAt?: number
  createdAt: number
  updatedAt: number
  /** Timestamp of last activity: user message sent, agent content received, or agent completion. Used for sort order. */
  lastActiveAt?: number

  /** Messages queued while the agent was running. The next one is dispatched automatically on completion. */
  queuedMessages?: QueuedMessage[]
  /** When true, auto-dispatch of queued messages is suspended (e.g. user clicked Stop). Cleared when the user sends or queues again. */
  queuePaused?: boolean

  // Display name (auto-generated from first prompt)
  displayName: string | null

  /** Public share token. When set, the chat is viewable read-only at
   *  /share/<shareId> without auth. Null/undefined = private. */
  shareId?: string | null

  /** When true, the chat is hidden from the main sidebar list and shown in the
   *  "Archived" section instead. Archiving preserves everything (including the
   *  share link); it is reversible, unlike deletion. */
  archived?: boolean

  /** Pinned chats sort to the top of the sidebar and command palettes. */
  pinned?: boolean

  /** Present only when this chat was created by a scheduled job run (e.g.
   *  startJobExecution in the agent-lifecycle cron). Null for ordinary chats
   *  created directly by the user — those never get a ScheduledJobRun. Used
   *  to show the chat in the sidebar (job name + run time) since these chats
   *  never get a displayName. */
  scheduledJobRun?: ChatScheduledJobRun | null

  /** When this chat was branched from another chat, the parent's id. */
  parentChatId?: string

  /** Array of preview items open in this chat's preview pane.
   *  Multiple items can be open and user can switch between them. */
  previewItems?: Array<
    | { type: "file"; filePath: string; filename: string }
    | { type: "terminal"; id: string }
    | { type: "server"; port: number; url: string }
    | { type: "plan"; content: string; messageId: string }
    | { type: "directory"; dirPath: string }
    | { type: "changes" }
  >

  /** Index of the currently active preview item in previewItems array */
  activePreviewIndex?: number

  /** Whether the preview pane is hidden (items preserved but pane collapsed) */
  previewPaneHidden?: boolean

  // Status
  status: ChatStatus
  /** Client-only: direct send is awaiting acknowledgement from the server. */
  pendingSend?: boolean
  /** Assistant identity owning this browser's outstanding direct-send POST. */
  pendingSendAssistantMessageId?: string
  /** Client-only: this browser's direct send that failed before the server
   *  saved it. Its error stays until the next send or until the server moves on. */
  failedSendMessageId?: string
  /** Browser-local files for a failed send that never uploaded them. */
  failedSendFiles?: File[]

  /** Server-confirmed terminal failure eligible for explicit queue continuation. */
  recoverableAssistantMessageId?: string

  /** Last agent/streaming error message, surfaced when status is "error"
   *  (real agent error → Retry) or "disconnected" (SSE stream died → Reload).
   *  Cleared on the next send. */
  errorMessage?: string
  /** Structured server hint for recovery controls; absent on legacy history. */
  errorCode?: string

  /** When status is "error", classifies the failure. "crash" = the agent
   *  process exited without completing — often transient, so the UI offers
   *  Reload (when partial output streamed) instead of Retry. "incomplete" = the
   *  turn ended with no terminal event and no output; the agent may still be
   *  running in the background, so the UI offers Reload instead of Retry.
   *  "secrets" = client-only: the send was refused because its Daytona secrets
   *  couldn't be set up (the key is never passed raw instead); the UI offers
   *  Retry, and Report once a retry has failed too.
   *  Cleared on the next send. */
  errorKind?: "crash" | "incomplete" | "secrets"

  /** Client-only: consecutive sends refused before the turn could start. */
  secretsFailureCount?: number
  /** The retry that can add a persisted Claude failure to those refusals. */
  secretsRetryAssistantMessageId?: string

  /** Set when a merge targets this branch but sandbox was stopped. Triggers pull on next execute. */
  needsSync?: boolean

  /** Count of new, non-ignored files still outside a commit at the last
   * completed turn's successful Git status check. */
  uncommittedFilesCount?: number

  /** Whether the sandbox's repo has any commits at all, from that same
   * check. Needed alongside uncommittedFilesCount — a chat can have zero
   * uncommitted files yet still have commits that only exist in the
   * sandbox. */
  hasCommits?: boolean

  /** Set if the last attempt to fetch this chat's messages from the server
   *  failed. Suppresses auto-retry on subsequent selects until the user
   *  explicitly retries. */
  messagesLoadFailed?: boolean
}

export type ChatStatus =
  | "pending"
  | "creating"
  | "ready"
  | "running"
  /** The agent itself returned an error. Recovery: resend the last message (Retry). */
  | "error"
  /** The SSE stream died before the turn finished. The agent may still be
   *  running in the background; recovery: refresh the chat history (Reload). */
  | "disconnected"

/** A message that the user submitted while the agent was busy. Files are not persisted. */
export interface QueuedMessage {
  reasoningEffort?: string
  id: string
  content: string
  agent?: string
  model?: string
  clientId?: string
  lastError?: string
  /** Still being saved to the server queue from this tab. */
  pendingSync?: boolean
  /** Stable identity for reconciling the queue with its persisted user bubble. */
  userMessageId?: string
  status?: string
  /** Client presentation only; does not bypass server ordering. */
  sendImmediately?: boolean
}

export type Theme = "light" | "dark" | "system"

/** Which finished scheduled-job runs email the owner (see lib/server/email). */
export type EmailScheduledRuns = "all" | "failures" | "off"

/** PR description format options */
export type PRDescriptionType = "short" | "long" | "commits" | "none"

export interface Settings {
  // null means "no preference" — resolve via getDefaultAgent() at the call site.
  defaultAgent: string | null
  defaultModel: string | null
  theme: Theme
  /** When true, run pre-push hooks during autopush (removes --no-verify flag) */
  enablePrepushHooks: boolean
  /** Default description format pre-selected when opening the Create PR dialog */
  defaultPrDescriptionType: PRDescriptionType
  /** Notify (toast on web, native notification on desktop) when an agent turn finishes */
  notifyOnAgentFinished: boolean
  /** Notify when an agent's auto-push delivers new commits */
  notifyOnAgentCommitted: boolean
  /** Developer: expose the Eliza test agent in the agent picker (off by default) */
  elizaEnabled: boolean
  /** Play a sound when a notification is shown */
  notificationSound: boolean
  /**
   * Which scheduled-job runs send an email to the account's address. Each job
   * can additionally opt out via ScheduledJob.emailNotifications.
   */
  emailScheduledRuns: EmailScheduledRuns
  /** Show the command palette (⌘K) button in the chat header / welcome view. Off by default — the shortcut still works either way. */
  showCommandPaletteButton: boolean
  /**
   * Developer (admin-only): override the agent-lifecycle cron's hard timeout
   * for this admin's own runs, in minutes. Null means "use the server
   * default" (see app/api/cron/agent-lifecycle/_lib/constants). Ignored for
   * non-admins even if present — enforced server-side on write and read.
   */
  maxAgentRunMinutes: number | null
}

export type { Credentials, CredentialFlags } from "./credentials"

// Re-export GitHub types from common
export type { GitHubRepo, GitHubBranch } from "@background-agents/common"

// File upload types
export interface PendingFile {
  id: string
  file: File
  name: string
  size: number
}

// =============================================================================
// SSE Event Types
// =============================================================================

/** Finalization steps the stream reports after the agent's last output. */
export type TurnPhase = "cleaning" | "usage" | "pushing" | "checking"

export interface SSEUpdateEvent {
  status: "running" | "completed" | "error"
  content: string
  toolCalls: Array<{
    tool: string
    summary: string
    fullSummary?: string
    output?: string
  }>
  contentBlocks: Array<
    | { type: "text"; text: string }
    | { type: "tool_calls"; toolCalls: Array<{ tool: string; summary: string; fullSummary?: string; output?: string }> }
  >
  cursor: number
  sessionId?: string
  error?: string
  code?: string
}

export interface SSECompleteEvent {
  status: "completed" | "error"
  sessionId?: string
  error?: string
  code?: string
  /** When status is "error", classifies the failure. "crash" = the agent
   *  process exited without completing; "incomplete" = the turn ended with no
   *  terminal event and no output → the UI may offer Reload over Retry. */
  errorKind?: "crash" | "incomplete"
  cursor: number
  /** Present only when the backend successfully checked and persisted Git status. */
  uncommittedFilesCount?: number
  /** Present alongside uncommittedFilesCount, same conditions. */
  hasCommits?: boolean
  /** Conflict state after agent completion - allows frontend to update warning icon */
  conflictState?: {
    inRebase: boolean
    inMerge: boolean
    conflictedFiles: string[]
  }
  /** Set when the post-completion auto-push transferred new commits to the remote */
  push?: {
    branch: string
    commits: number
    commitSha?: string
  }
}
