/**
 * Shared types for upstream-agents packages
 */

// =============================================================================
// Content Blocks (for displaying agent output)
// =============================================================================

export interface ToolCall {
  tool: string
  summary: string
  fullSummary?: string
  filePath?: string
  /** Multiple file paths, for tools (e.g. SendUserFile) that act on more than one file at once. */
  filePaths?: string[]
  output?: string
  /** Only on a subagent: the id its steps point to with `parentId`. */
  id?: string
  /** Only on a step a subagent ran: the `id` of that subagent. */
  parentId?: string
  /** Only on a subagent: true once its result is in. */
  done?: boolean
}

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "tool_calls"; toolCalls: ToolCall[] }
