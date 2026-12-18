/**
 * Agent Session utilities for Simple Chat
 * Uses shared code from @background-agents/common
 */

import {
  createSession,
  getSession,
  type Event,
  type EndEvent,
} from "@background-agents/sdk"
import {
  agentToProvider,
  type Agent,
  type ContentBlock,
  type ToolCall,
} from "@background-agents/common"
import {
  buildSystemPrompt,
  buildContentBlocks,
  type SkillCatalogEntry,
} from "./session"
import {
  setupClaudePermissions,
  setupCodexPermissions,
  renderOpenCodePermissionEnv,
} from "@background-agents/agent-configuration/permissions"
import {
  setupMcpForAgent,
  type AgentMcpServer,
} from "@background-agents/agent-configuration/mcp"
import { DEFAULT_GIT_POLICY } from "./git-policy"
import { SECRETS_UNAVAILABLE_CODE, TURN_SECRETS_UNAVAILABLE_MESSAGE } from "./secrets-failure"
import type { Sandbox as DaytonaSandbox } from "@daytonaio/sdk"
import { inspectSandboxFailure, type SandboxFailure } from "./sandbox-health"

// Re-export Agent type for convenience
export type { Agent }

/**
 * Best-effort serialization of an unknown thrown value. Avoids the
 * "Unknown error" trap when something non-Error (a plain object, an SDK
 * rejection, a string) bubbles up — at minimum we surface *what* it was.
 */
export function formatAgentError(err: unknown): string {
  if (err instanceof Error) {
    const name = err.name && err.name !== "Error" ? `${err.name}: ` : ""
    const cause = (err as { cause?: unknown }).cause
    const causeMsg =
      cause instanceof Error
        ? ` (cause: ${cause.message})`
        : cause != null
        ? ` (cause: ${String(cause)})`
        : ""
    return `${name}${err.message || "Error"}${causeMsg}`
  }
  if (typeof err === "string") return err || "Empty error"
  if (err && typeof err === "object") {
    try {
      const json = JSON.stringify(err)
      if (json && json !== "{}") return json
    } catch {
      /* fall through */
    }
  }
  return String(err)
}

// =============================================================================
// Types
// =============================================================================

export interface AgentSessionOptions {
  /** Preallocated handle used to scope host credential reads to this run. */
  backgroundSessionId?: string
  repoPath: string
  previewUrlPattern?: string
  sessionId?: string
  agent?: Agent
  model?: string
  env?: Record<string, string>
  /** When true, agent should plan before acting */
  planMode?: boolean
  reasoningEffort?: string
  /**
   * Discovered skills to inject as a structured catalog in the system prompt.
   * Populated by scanning .agents/skills/ after install.
   */
  skills?: SkillCatalogEntry[]
  /**
   * MCP servers to expose to the agent. The web layer loads these from
   * `McpServerConnection` and gets each one's token before passing them
   * in — this module stays generic and doesn't touch the DB.
   */
  mcpServers?: AgentMcpServer[]
}

// =============================================================================
// Background Session
// =============================================================================

export interface BackgroundStartOptions {
  /** Previous conversation history to inject as context (e.g., on agent switch). */
  history?: readonly { role: "user" | "assistant"; content: string }[]
}

export interface BackgroundAgentSession {
  backgroundSessionId: string
  start: (prompt: string, options?: BackgroundStartOptions) => Promise<void>
}

export async function createBackgroundAgentSession(
  sandbox: DaytonaSandbox,
  options: AgentSessionOptions
): Promise<BackgroundAgentSession> {
  const systemPrompt = buildSystemPrompt(
    options.repoPath,
    options.previewUrlPattern,
    options.skills
  )

  // Map agent type to SDK provider name
  const agent = options.agent || "opencode"
  const provider = agentToProvider[agent] || "opencode"

  // Set up git safety hooks based on agent type
  // This blocks dangerous git operations (push, rebase, reset --hard, etc.)
  if (agent === "claude-code") {
    await setupClaudePermissions(sandbox, DEFAULT_GIT_POLICY)
  } else if (agent === "codex") {
    await setupCodexPermissions(sandbox, DEFAULT_GIT_POLICY)
  }

  // Write per-agent MCP config files for the connected MCP servers.
  // Must run before createSession() so the CLI loads them on spawn.
  // Always call — even with an empty list — so that disconnecting the last
  // server overwrites the previous on-disk config in a reused sandbox. Skipping
  // the call here would leave stale entries the agent CLI still loads.
  if (options.mcpServers) {
    try {
      await setupMcpForAgent(sandbox, {
        agent,
        servers: options.mcpServers,
      })
    } catch (err) {
      // MCP setup is best-effort — a failure here shouldn't block the turn.
      console.error("[agent-session] setupMcpForAgent failed:", err)
    }
  }

  // For OpenCode in non-plan mode, inject default permission rules via environment variable
  // (Plan mode permissions are handled by the agent's buildCommand)
  const env = { ...options.env }
  if (agent === "opencode" && !options.planMode) {
    env.OPENCODE_PERMISSION = renderOpenCodePermissionEnv(DEFAULT_GIT_POLICY)
  }

  const bgSession = await createSession(provider, {
    backgroundSessionId: options.backgroundSessionId,
    sandbox,
    systemPrompt,
    sessionId: options.sessionId,
    cwd: options.repoPath,
    model: options.model,
    env: Object.keys(env).length > 0 ? env : undefined,
    planMode: options.planMode,
    reasoningEffort: options.reasoningEffort,
  })

  return {
    backgroundSessionId: bgSession.id,
    async start(prompt: string, options?: BackgroundStartOptions) {
      await bgSession.start(prompt, {
        ...(options?.history?.length && { history: options.history }),
      })
    },
  }
}

/**
 * Rehydrate an existing background session handle. Every read/control entry
 * point below (finalize, cancel, snapshot) needs the same thing: rebuild the
 * system prompt from the session options and re-attach to the running session.
 * Centralized here so the prompt-build arguments stay in sync across callers.
 */
async function getBackgroundSession(
  sandbox: DaytonaSandbox,
  backgroundSessionId: string,
  options: AgentSessionOptions
) {
  const systemPrompt = buildSystemPrompt(
    options.repoPath,
    options.previewUrlPattern,
    options.skills
  )
  return getSession(backgroundSessionId, { sandbox, systemPrompt })
}

// =============================================================================
// Polling
// =============================================================================

/**
 * Cumulative snapshot of an agent session at a point in time.
 * Source of truth: the event log file in the sandbox.
 */
export interface AgentSnapshot {
  status: "running" | "completed" | "error"
  content: string
  toolCalls: ToolCall[]
  contentBlocks: ContentBlock[]
  error?: string
  /** When status is "error", classifies the failure so the UI can pick the
   *  right recovery action. "crash" = the agent process exited without
   *  completing (often transient, and any partial turn may have been persisted
   *  server-side) → the UI may offer Reload instead of Retry. "incomplete" = the
   *  wire stream ended with no terminal event and no output → the agent may still
   *  be running in the background, so the UI offers Reload (refresh history)
   *  rather than resending. Specific failures that carry their own guidance (e.g.
   *  model-not-available) stay undefined. */
  errorKind?: "crash" | "incomplete"
  sessionId?: string
  /** True only when this snapshot is a fallback produced after
   *  snapshotBackgroundAgent FAILED to read/parse the session (a transient
   *  sandbox/network hiccup), rather than a fresh read of the event log. It
   *  is NOT evidence that the agent crashed or that its output is gone —
   *  callers should retry a bounded number of times instead of immediately
   *  broadcasting/persisting this as a real terminal state. See
   *  snapshotBackgroundAgent's `previous` param. */
  transientReadFailure?: boolean
  /** Confirmed control-plane failure or exhausted filesystem. Finalizers must
   * stop any surviving process before releasing the turn. */
  sandboxFailure?: SandboxFailure
  /** A known, durably prepared execution has not launched yet. Unlike an
   * unreadable legacy session, the SDK can atomically abort this attempt. */
  startupPending?: boolean
  startupPreparedAt?: number
}

/**
 * Derive {content, toolCalls, contentBlocks, status, error} from a list of
 * events. Pass cumulative events to get a cumulative summary; pass deltas to
 * get a delta summary.
 */
function summarizeEvents(
  events: Event[],
  running: boolean,
  sessionId: string | null
): AgentSnapshot {
  const { content, toolCalls, contentBlocks } = buildContentBlocks(events)

  const crashEvent = events.find(
    (e) => (e as { type: string }).type === "agent_crashed"
  ) as { type: "agent_crashed"; message?: string; output?: string } | undefined
  if (crashEvent) {
    const baseMsg = crashEvent.message ?? "Process exited without completing"
    // The wrapper captures the agent process's last ~4KB of non-JSON
    // stdout/stderr in `output`. That's where the actual reason (auth
    // failure, missing binary, panic, etc.) lives — surface it.
    const error = crashEvent.output
      ? `${baseMsg}\n\n${crashEvent.output}`
      : baseMsg
    // A bare process crash ("exited without completing") is often transient and
    // its partial turn may already be persisted, so tag it "crash" → the UI can
    // offer Reload. Synthesized crashes with a specific cause (e.g.
    // model-not-available) get a tailored message and stay a plain error → Retry.
    const errorKind = /exited without completing/i.test(baseMsg)
      ? ("crash" as const)
      : undefined
    return {
      status: "error",
      content,
      toolCalls,
      contentBlocks,
      error,
      errorKind,
      sessionId: sessionId || undefined,
    }
  }

  const endEvent = events.find((e): e is EndEvent => e.type === "end") as
    | (EndEvent & { error?: string })
    | undefined

  if (endEvent?.error) {
    return {
      status: "error",
      content,
      toolCalls,
      contentBlocks,
      error: endEvent.error === SECRETS_UNAVAILABLE_CODE ? TURN_SECRETS_UNAVAILABLE_MESSAGE : endEvent.error,
      sessionId: sessionId || undefined,
    }
  }

  // A provider can flush its final reply before the wrapper has exited.
  // Retain ownership until execution stops, even though the reply is visible.
  const isCompleted = !!endEvent && !running

  if (!running && !endEvent) {
    const hasOutput = !!content?.trim() || toolCalls.length > 0
    return {
      status: hasOutput ? "completed" : "error",
      content,
      toolCalls,
      contentBlocks,
      error: hasOutput ? undefined : "Agent stopped without completing",
      // The agent may still be running in the background; refreshing the chat
      // history recovers the turn rather than resending and duplicating it.
      errorKind: hasOutput ? undefined : ("incomplete" as const),
      sessionId: sessionId || undefined,
    }
  }

  return {
    status: isCompleted ? "completed" : "running",
    content,
    toolCalls,
    contentBlocks,
    sessionId: sessionId || undefined,
  }
}

/**
 * Advance the bg session's per-turn meta after a turn has completed by
 * triggering one getEvents() call. snapshotBackgroundAgent is read-only and
 * doesn't perform this bookkeeping; without it, the next start() in the
 * same session would write to the just-finished turn's outputFile.
 *
 * Best-effort: errors are swallowed because the snapshot has already been
 * persisted to the DB and the wire state has settled.
 */
export async function finalizeTurn(
  sandbox: DaytonaSandbox,
  backgroundSessionId: string,
  options: AgentSessionOptions
): Promise<void> {
  try {
    const bgSession = await getBackgroundSession(
      sandbox,
      backgroundSessionId,
      options
    )
    await bgSession.getEvents()
  } catch {
    /* best effort */
  }
}

/**
 * Cancel a running background agent by killing its process.
 * Called when the user clicks "Stop" to terminate the agent.
 */
export async function cancelBackgroundAgent(
  sandbox: DaytonaSandbox,
  backgroundSessionId: string,
  options: AgentSessionOptions,
  strict = false,
  writeMetadata = true,
): Promise<void> {
  try {
    const bgSession = await getBackgroundSession(
      sandbox,
      backgroundSessionId,
      options
    )

    await bgSession.cancel(writeMetadata ? undefined : { writeMetadata: false })
  } catch (err) {
    console.error("[cancelBackgroundAgent] Error:", err)
    if (strict) throw err
    // Don't rethrow - cancellation is best-effort
  }
}

/**
 * Read cumulative state by re-parsing the entire event log on disk in the
 * sandbox. Use on connect, on reconnect, and for any persistence write
 * where you need the full snapshot. Does not advance the session's cursor.
 *
 * @param previous The last snapshot this caller successfully observed for
 * this session (if any). If the read below throws — a transient hiccup
 * talking to the sandbox (network blip, a brief race reading the output
 * file, notably possible right as a process crashes) rather than the agent
 * log actually reporting a crash — we fall back to `previous` (tagged
 * `transientReadFailure: true`) instead of fabricating an empty snapshot.
 * Callers that broadcast/persist snapshots MUST check `transientReadFailure`
 * and retry rather than treating the fallback as real content loss: without
 * `previous`, a bare read failure used to return `content: ""` with
 * `status: "error"`, which streamed as a wire update and got persisted as
 * the final message body — wiping a transcript that was still on disk.
 */
export async function snapshotBackgroundAgent(
  sandbox: DaytonaSandbox,
  backgroundSessionId: string,
  options: AgentSessionOptions,
  previous?: AgentSnapshot | null
): Promise<AgentSnapshot> {
  try {
    const bgSession = await getBackgroundSession(
      sandbox,
      backgroundSessionId,
      options
    )

    const result = (await bgSession.getSnapshot()) as {
      events: Event[]
      sessionId: string | null
      cursor: string
      running?: boolean
      runPhase?: "idle" | "starting" | "running" | "stopped"
      launchPreparedAt?: string
    }

    // persistTurn makes the chat visible before bgSession.start has finished
    // writing the first job handle. A second browser/cron can observe the
    // initial session metadata in that gap. It is not a failed agent turn.
    if (result.runPhase === "idle") {
      const preparedAt = result.launchPreparedAt ? Date.parse(result.launchPreparedAt) : NaN
      if (Number.isFinite(preparedAt)) {
        return {
          status: "running", content: "", toolCalls: [], contentBlocks: [],
          startupPending: true, startupPreparedAt: preparedAt,
        }
      }
      return previous
        ? { ...previous, transientReadFailure: true }
        : { status: "running", content: "", toolCalls: [], contentBlocks: [], transientReadFailure: true }
    }

    const running =
      typeof result.running === "boolean"
        ? result.running
        : await bgSession.isRunning()

    const snapshot = summarizeEvents(result.events, running, result.sessionId)
    if (snapshot.status === "error") {
      const sandboxFailure = await inspectSandboxFailure(sandbox)
      if (sandboxFailure) return { ...snapshot, error: sandboxFailure.reason, sandboxFailure }
    }
    return snapshot
  } catch (err) {
    console.error(`[snapshotBackgroundAgent] Error (sandbox=${sandbox.id} session=${backgroundSessionId}):`, err)
    const sandboxFailure = await inspectSandboxFailure(sandbox)
    if (sandboxFailure) {
      return {
        content: "", toolCalls: [], contentBlocks: [], ...previous,
        status: "error", error: sandboxFailure.reason,
        transientReadFailure: false, sandboxFailure,
      }
    }
    if (previous) {
      return { ...previous, transientReadFailure: true }
    }
    return {
      status: "error",
      content: "",
      toolCalls: [],
      contentBlocks: [],
      error: formatAgentError(err),
      transientReadFailure: true,
    }
  }
}
