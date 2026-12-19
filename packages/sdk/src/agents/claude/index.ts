/**
 * Claude Code CLI Agent Definition
 */

import { reasoningEffortArgs } from "../../reasoning-effort"
import type { AgentDefinition, CommandSpec, ParseContext, RunOptions } from "../../core/agent"
import type { CodeAgentSandbox } from "../../types/provider"
import type { Event } from "../../types/events"
import { parseClaudeLine } from "./parser"
import { CLAUDE_TOOL_MAPPINGS } from "./tools"
import { escapeShell } from "../../utils/shell"
import { CLAUDE_OAUTH_RUNNER_PATH, CLAUDE_OAUTH_RUNNER_SOURCE } from "./oauth-runner"
import { CLAUDE_CODE_VERSION, getPackageName } from "../../utils/install"

/** Claude credentials directory */
const CLAUDE_CREDENTIALS_DIR = "/home/daytona/.claude"
/** Claude credentials file */
const CLAUDE_CREDENTIALS_FILE = "/home/daytona/.claude/.credentials.json"
/** Environment variable name for Claude Code credentials */
const CLAUDE_CODE_CREDENTIALS_ENV = "CLAUDE_CODE_CREDENTIALS"

/**
 * Default environment variables applied to every Claude CLI invocation.
 *
 * CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 disables all background task
 * functionality in the Claude Code CLI. We hardcode it on by default so
 * background sessions never spawn detached background tasks.
 *
 * ENABLE_CLAUDEAI_MCP_SERVERS=false stops the CLI from auto-loading the
 * connectors (Gmail, Drive, ...) on the claude.ai account behind
 * subscription OAuth credentials. Otherwise those tools reach the agent
 * unscoped, outside whatever MCP servers the caller configured.
 *
 * MCP_CONNECTION_NONBLOCKING=false makes each run wait (up to MCP_TIMEOUT)
 * for the configured MCP servers to connect before the first model call.
 * Otherwise a slow remote server is still "pending" when the agent looks for
 * its tools, and the agent concludes they don't exist.
 *
 * MCP_DISCOVERY_CACHE=false always fetches a fresh tools/list. A server's
 * listing can change between runs (e.g. Gmail tools follow the connection's
 * tool policy), so a cached listing would hide newly allowed tools.
 *
 * CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=0 keeps the caller's env vars visible to
 * the agent's Bash commands. The OAuth runner launches the CLI with
 * CLAUDE_CODE_ENTRYPOINT=local-agent, which turns the scrub on by default,
 * and the scrub drops any var whose value looks like a credential (e.g. a
 * DATABASE_URL with a password). Turning it off doesn't expose the runner's
 * credentials: the runner deletes ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN,
 * ANTHROPIC_CUSTOM_HEADERS and its token vars before starting the CLI, and
 * the CLI keeps CLAUDE_CODE_OAUTH_TOKEN out of subprocesses either way.
 * Non-runner runs never had the scrub on, so they are unchanged (an
 * ANTHROPIC_API_KEY passed in env was visible to Bash before and still is).
 *
 * Callers can override any of these via RunOptions.env.
 */
const CLAUDE_DEFAULT_ENV: Record<string, string> = {
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
  ENABLE_CLAUDEAI_MCP_SERVERS: "false",
  MCP_CONNECTION_NONBLOCKING: "false",
  MCP_DISCOVERY_CACHE: "false",
  CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "0",
}

/**
 * Claude agent-specific setup: write credentials from environment variable.
 *
 * When CLAUDE_CODE_CREDENTIALS environment variable is set, this function
 * writes its contents to ~/.claude/.credentials.json. This allows credentials
 * to be passed via environment variable instead of writing the file manually.
 *
 * The value should be the JSON content of the credentials file, e.g.:
 * {"claudeAiOauth":{"accessToken":"sk-ant-oa..."}}
 *
 * Custom-endpoint runs (ANTHROPIC_BASE_URL set, no subscription token) instead
 * remove a stale ~/.claude/.credentials.json left by an earlier standard run in
 * the same sandbox, so a leftover subscription/OAuth token can't shadow the
 * custom endpoint's ANTHROPIC_API_KEY/ANTHROPIC_AUTH_TOKEN auth. In this app that
 * file is only ever written from CLAUDE_CODE_CREDENTIALS, so removing it is safe.
 */
async function claudeSetup(
  sandbox: CodeAgentSandbox,
  env: Record<string, string>
): Promise<void> {
  if (env.CLAUDE_CODE_TOKEN_URL && env.CLAUDE_CODE_TOKEN_AUTH) {
    if (!sandbox.executeCommand) {
      throw new Error("Shared Claude OAuth recovery requires sandbox command execution")
    }
    const executeCommand = sandbox.executeCommand.bind(sandbox)
    async function runSetupCommand(command: string, timeout: number, message: string) {
      try {
        const result = await executeCommand(command, timeout)
        if (result.exitCode !== 0) throw new Error(message)
        return result
      } catch {
        // Commands and transport errors may contain credentials. Fail setup
        // with operation context only, never the raw output or original error.
        throw new Error(message)
      }
    }

    const versionError = `Shared OAuth recovery requires Claude Code ${CLAUDE_CODE_VERSION} on PATH`
    let version = await executeCommand("claude --version", 15).catch(() => {
      // A missing/broken CLI can be repaired by the pinned installation below.
      console.warn("[claude-setup] Could not check the installed Claude version; installing the tested version")
      return { exitCode: 1, output: "" }
    })
    if (version.exitCode !== 0 || version.output.trim().split(/\s/)[0] !== CLAUDE_CODE_VERSION) {
      await runSetupCommand(
        `sudo -n npm install -g ${getPackageName("claude")}`,
        120,
        `Failed to install Claude Code ${CLAUDE_CODE_VERSION} for shared OAuth recovery`
      )
      version = await runSetupCommand("claude --version", 15, versionError)
      if (version.output.trim().split(/\s/)[0] !== CLAUDE_CODE_VERSION) throw new Error(versionError)
    }

    // The host owns shared refresh credentials. Clear an earlier subscription
    // file, then install a static protocol bridge without embedding any token.
    await runSetupCommand(
      `rm -f '${CLAUDE_CREDENTIALS_FILE}' && printf '%s' '${escapeShell(CLAUDE_OAUTH_RUNNER_SOURCE)}' > '${CLAUDE_OAUTH_RUNNER_PATH}' && chmod 600 '${CLAUDE_OAUTH_RUNNER_PATH}'`,
      30,
      "Failed to install the shared Claude OAuth runner"
    )
    return
  }

  if (!sandbox.executeCommand) return

  const credentialsJson = env[CLAUDE_CODE_CREDENTIALS_ENV]
  if (credentialsJson) {
    // Escape single quotes for shell command
    const safeCredentials = escapeShell(credentialsJson)

    // Create directory and write credentials file with secure permissions
    await sandbox.executeCommand(
      `mkdir -p '${CLAUDE_CREDENTIALS_DIR}' && echo '${safeCredentials}' > '${CLAUDE_CREDENTIALS_FILE}' && chmod 600 '${CLAUDE_CREDENTIALS_FILE}'`,
      30
    )
    return
  }

  // Custom endpoint run: clear any stale credentials file from a prior standard run.
  if (env.ANTHROPIC_BASE_URL) {
    await sandbox.executeCommand(`rm -f '${CLAUDE_CREDENTIALS_FILE}'`, 10)
  }
}

/**
 * Claude Code CLI agent definition.
 *
 * Interacts with the Claude CLI tool which outputs JSON lines in stream-json format.
 */
export const claudeAgent: AgentDefinition = {
  name: "claude",

  toolMappings: CLAUDE_TOOL_MAPPINGS,

  capabilities: {
    supportsSystemPrompt: true,
    supportsResume: true,
    supportsPlanMode: true,
    supportsStdinPrompt: true,
    setup: claudeSetup,
  },

  buildCommand(options: RunOptions): CommandSpec {
    const args: string[] = reasoningEffortArgs("claude", options.model, options.reasoningEffort)

    // Print mode for non-interactive usage
    args.push("-p")

    // Add output format flag for JSON streaming (requires --verbose)
    args.push("--output-format", "stream-json", "--verbose")

    // Enable CLI-enforced plan mode (read-only)
    // Must be set BEFORE --dangerously-skip-permissions check
    if (options.planMode) {
      args.push("--permission-mode", "plan")
    } else {
      // Only skip permission prompts when NOT in plan mode
      // In plan mode, we want the CLI to enforce read-only restrictions
      args.push("--dangerously-skip-permissions")
    }

    // Apply system prompt via native CLI flag when provided
    if (options.systemPrompt) {
      args.push("--system-prompt", options.systemPrompt)
    }

    // Add model if specified (e.g., "sonnet", "opus", "claude-sonnet-4-5-20250929")
    if (options.model) {
      args.push("--model", options.model)
    }

    // Resume session if provided
    if (options.sessionId) {
      args.push("--resume", options.sessionId)
    }

    // With the prompt on stdin, pass no prompt argument at all: `claude -p`
    // then reads stdin. A trailing "--" or "-" would be taken as prompt text,
    // so a `/skill` prompt would no longer start with "/" and not expand.
    // The OAuth runner likewise reads stdin when it sees no "--".
    if (options.prompt && !options.promptFromStdin) {
      // The "--" sentinel signals end-of-options to the Claude CLI's argument parser
      args.push("--")
      args.push(options.prompt)
    }

    return {
      cmd: options.env?.CLAUDE_CODE_TOKEN_URL && options.env.CLAUDE_CODE_TOKEN_AUTH ? "node" : "claude",
      args: options.env?.CLAUDE_CODE_TOKEN_URL && options.env.CLAUDE_CODE_TOKEN_AUTH
        ? [CLAUDE_OAUTH_RUNNER_PATH, ...args] : args,
      // Hardcode the background-task-disabling default, but let any
      // caller-provided env override it.
      env: { ...CLAUDE_DEFAULT_ENV, ...options.env },
    }
  },

  parse(line: string, _context: ParseContext): Event | Event[] | null {
    return parseClaudeLine(line, this.toolMappings)
  },
}
