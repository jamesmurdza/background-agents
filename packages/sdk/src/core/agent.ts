/**
 * Core Agent Definition Interface
 *
 * This is the minimal interface for implementing a new agent.
 * No inheritance required - just implement this interface.
 */

import type { Event } from "../types/events"
import type { CodeAgentSandbox } from "../types/provider"

/**
 * Command specification returned by buildCommand()
 */
export interface CommandSpec {
  /** The CLI command to run */
  cmd: string
  /** Arguments to pass to the command */
  args: string[]
  /** Environment variables for this command */
  env?: Record<string, string>
  /** If true, wrap in bash for stderr handling */
  wrapInBash?: boolean
  /** Working directory for the command */
  cwd?: string
}

/**
 * Context passed to parse() for stateful parsing
 */
export interface ParseContext {
  /** Mutable state for stateful parsing (e.g., Gemini tool buffer) */
  state: Record<string, unknown>
  /** Current session ID if known */
  sessionId: string | null
}

/**
 * Run options passed to buildCommand()
 */
export interface RunOptions {
  prompt?: string
  model?: string
  sessionId?: string
  timeout?: number
  systemPrompt?: string
  env?: Record<string, string>
  /** Working directory for the agent process */
  cwd?: string
  /** Native reasoning-effort control for this invocation, independent of permissions. */
  reasoningEffort?: string
  /** When true, use read-only plan mode; this is not reasoning effort. */
  planMode?: boolean
  /**
   * The prompt arrives on the process's standard input instead of in
   * `prompt` (which is then unset). Only passed to agents that declare
   * `capabilities.supportsStdinPrompt`. The command must read the whole
   * prompt from stdin, exactly as it would have used `prompt`.
   */
  promptFromStdin?: boolean
}

/**
 * Agent capabilities - optional features an agent supports
 */
export interface AgentCapabilities {
  /** Agent supports native system prompt (vs synthetic prefix) */
  supportsSystemPrompt?: boolean
  /** Agent supports session resumption */
  supportsResume?: boolean
  /** Agent supports plan mode (read-only execution) */
  supportsPlanMode?: boolean
  /**
   * Agent can read its prompt from stdin (see `RunOptions.promptFromStdin`).
   * Background sessions then deliver the prompt as a file on stdin, so long
   * prompts (e.g. replayed history) aren't limited by Linux's 128 KiB
   * single-argument cap.
   */
  supportsStdinPrompt?: boolean
  /** Agent requires special setup (e.g., login) */
  setup?: (sandbox: CodeAgentSandbox, env: Record<string, string>) => Promise<void>
}

/**
 * The core agent definition interface.
 *
 * Implement this interface to add a new agent. No inheritance required.
 *
 * @example
 * ```typescript
 * export const myAgent: AgentDefinition = {
 *   name: 'my-agent',
 *   toolMappings: { my_tool: 'shell' },
 *   buildCommand(options) {
 *     return { cmd: 'my-agent', args: ['--json', options.prompt ?? ''] }
 *   },
 *   parse(line, context) {
 *     const json = JSON.parse(line)
 *     if (json.type === 'text') return { type: 'token', text: json.content }
 *     return null
 *   },
 * }
 * ```
 */
export interface AgentDefinition {
  /** Unique agent identifier */
  readonly name: string

  /** Tool name mappings (provider-specific -> canonical) */
  readonly toolMappings: Record<string, string>

  /** Optional agent capabilities */
  readonly capabilities?: AgentCapabilities

  /**
   * Build the CLI command to run the agent
   */
  buildCommand(options: RunOptions): CommandSpec

  /**
   * Parse a line of output into event(s)
   * @returns Event, array of events, or null if line should be ignored
   */
  parse(line: string, context: ParseContext): Event | Event[] | null
}
