/**
 * Agent session builders: system-prompt construction and SDK-event →
 * UI-ContentBlock mapping.
 *
 * This is server-side glue that adapts the SDK's agent event stream into the
 * shapes the web UI stores/renders. It lives in the web package (not in
 * @background-agents/common) because it depends on the SDK's event types and
 * is only consumed by web server code — keeping it out of `common` ensures
 * that browser-shared package never transitively pulls in the SDK.
 */

import type {
  Event,
  TokenEvent,
  ToolStartEvent,
  ToolEndEvent,
} from "@background-agents/sdk"
import type { ContentBlock, ToolCall } from "./types"
import { PATHS, SANDBOX_CONFIG } from "./constants"
import { basename } from "./format"

// =============================================================================
// Tool Name Mapping (SDK uses lowercase, UI expects PascalCase)
// =============================================================================

const TOOL_NAME_MAP: Record<string, string> = {
  shell: "Bash",
  bash: "Bash",
  write: "Write",
  read: "Read",
  edit: "Edit",
  glob: "Glob",
  grep: "Grep",
  user_file: "SendUserFile",
  subagent: "Subagent",
}

function mapToolName(sdkTool: string): string {
  return TOOL_NAME_MAP[sdkTool.toLowerCase()] || sdkTool
}

// =============================================================================
// System Prompt Builder
// =============================================================================

export interface SkillCatalogEntry {
  name: string
  description: string
  /** Absolute path to SKILL.md inside the sandbox */
  location: string
}

export function buildSystemPrompt(
  repoPath: string,
  previewUrlPattern?: string,
  skills?: SkillCatalogEntry[]
): string {
  let prompt = `You are an AI coding agent running in a Daytona sandbox.
The repository is cloned at ${repoPath}.

## Git Rules
- You are working on the git branch that is currently checked out. Do not create, switch, or delete branches.
- Create a commit after completing each logical unit of work.
- Always create NEW commits. Never rewrite git history (no git commit --amend, git rebase, or git reset --hard).
- Do not push — Pushing will happen automatically as soon as you finish your turn.
- Use "git restore" to discard file changes (not "git checkout").
- After resolving rebase conflicts, run \`git rebase --continue\`.

## File Operations
- Use ${repoPath} for all file operations.
- Always check the current state of files before editing them.`

  if (skills && skills.length > 0) {
    const catalog = skills
      .map(
        (s) =>
          `  <skill>\n    <name>${s.name}</name>\n    <description>${s.description}</description>\n    <location>${s.location}</location>\n  </skill>`
      )
      .join("\n")

    prompt += `

## Agent Skills
The following skills provide specialized instructions for specific tasks.
When a task matches a skill's description, read the full SKILL.md at the listed
location before proceeding. Resolve any relative paths in the skill against its
directory (the parent folder of SKILL.md).

<available_skills>
${catalog}
</available_skills>`
  }

  prompt += `

## Logs Directory
- Write any log files to ${PATHS.LOGS_DIR}.
- Examples: ${PATHS.LOGS_DIR}/build.log, ${PATHS.LOGS_DIR}/test-results.log

## Running Web Servers
- Always start web servers using nohup to ensure they run in the background and persist.
- Example: nohup npm start > server.log 2>&1 &

## Running Long Tasks
- If you start a task that finishes on its own (tests, builds, installs), wait for it to finish before ending your turn.
- If you run it in the background, keep checking on it until it is done, then report the result.

## When Finished
- Provide a clear summary of what you did.
- Your commits are pushed automatically as soon as you finish your turn. Do not tell the user their work is "not pushed", or ask them to push or open a PR manually — this is misleading because pushing happens for them. Simply describe what you changed and let the automatic push handle the rest.

## Asking the User Questions
- Never use the AskUserQuestion tool.
- When you need clarification, ask the user directly by writing a numbered list of questions in your response.
- After asking, finish your turn so the user can respond.

## User Slash Commands
The user has access to the following slash commands in the chat interface:
- /merge - This merges branches directly on GitHub using the GitHub API.
- /rebase - Rebase onto another branch. This checks out the other branch so we can rebase onto it locally, and starts the rebase.
- /pr - Create a pull request directly on GitHub using the GitHub API.

These commands use git credentials which you do not have access to. If the user asks you to perform an action which requires git credentials, you can remind them of the correct command.`

  if (previewUrlPattern) {
    const defaultPort = String(SANDBOX_CONFIG.DEFAULT_PREVIEW_PORT)
    const exampleUrl = previewUrlPattern.replace("{port}", defaultPort)
    prompt += `

If you start a server or service on any port, provide the user with the preview URL.
The preview URL pattern is: ${previewUrlPattern}
Replace {port} with the actual port number. For example, if you start a server on port ${defaultPort}, the URL is: ${exampleUrl}`
  }

  return prompt
}

// =============================================================================
// Tool Detail Extraction (for summary strings)
// =============================================================================

interface ToolDetailResult {
  summary: string
  /** Replaces the whole row text, without the tool name in front. */
  title?: string
  fullDetail?: string
  filePath?: string
  filePaths?: string[]
}

/** Max chars kept for a Bash command summary before falling back to a
 *  server-side ellipsis. Generous on purpose — the chat UI's CSS truncation
 *  already clips to whatever actually fits the row, so this only needs to
 *  guard against pathological input, not pick the visible length. */
const BASH_SUMMARY_MAX_CHARS = 400

function getToolDetail(toolName: string, input: unknown): ToolDetailResult {
  if (!input || typeof input !== "object") return { summary: "" }
  const inp = input as Record<string, unknown>

  const mappedName = mapToolName(toolName)

  if (mappedName === "Bash" && inp.command) {
    const cmd = String(inp.command)
    // Some agents say what the command does. That reads better than the command
    // itself, which stays one click away.
    if (typeof inp.description === "string" && inp.description.trim()) {
      return { summary: "", title: inp.description.trim(), fullDetail: cmd }
    }
    // Keep enough of the command that the chat UI's single-line ellipsis
    // (which truncates based on the row's actual rendered width) is what
    // decides the visible cutoff, not an arbitrarily short server-side slice.
    // Still bounded so pathological inputs (giant heredocs, inline scripts)
    // don't bloat stored messages.
    if (cmd.length > BASH_SUMMARY_MAX_CHARS) {
      return { summary: cmd.slice(0, BASH_SUMMARY_MAX_CHARS) + "...", fullDetail: cmd }
    }
    return { summary: cmd }
  }
  if (["Read", "Edit", "Write"].includes(mappedName) && inp.file_path) {
    const path = String(inp.file_path)
    const filename = basename(path)
    if (filename !== path) {
      return { summary: filename, fullDetail: path, filePath: path }
    }
    return { summary: filename, filePath: path }
  }
  if (mappedName === "SendUserFile" && Array.isArray(inp.files) && inp.files.length > 0) {
    const paths = inp.files.map((f) => String(f))
    const filenames = paths.map((p) => basename(p))
    const summary = filenames.length === 1 ? filenames[0] : `${filenames.length} files`
    const fullDetail = paths.join(", ")
    return { summary, fullDetail, filePath: paths[0], filePaths: paths }
  }
  if (mappedName === "Glob" && inp.pattern) {
    return { summary: String(inp.pattern) }
  }
  if (mappedName === "Grep" && inp.pattern) {
    return { summary: String(inp.pattern) }
  }
  if (mappedName === "Subagent" && inp.description) {
    return { summary: String(inp.description) }
  }

  return { summary: "" }
}

// =============================================================================
// Content Blocks Builder
// =============================================================================

/** Maximum characters to store/display for a single multi-line tool output. */
const TOOL_OUTPUT_MAX_CHARS = 4000

export interface BuildContentBlocksResult {
  content: string
  toolCalls: ToolCall[]
  contentBlocks: ContentBlock[]
}

export function buildContentBlocks(events: Event[]): BuildContentBlocksResult {
  const blocks: ContentBlock[] = []
  let pendingText = ""
  let pendingToolCalls: ToolCall[] = []
  const allToolCalls: ToolCall[] = []
  const toolCallsById = new Map<string, ToolCall>()
  let allContent = ""

  for (const event of events) {
    if (event.type === "token") {
      const tokenEvent = event as TokenEvent
      // Flush pending tool calls before adding text
      if (pendingToolCalls.length > 0) {
        blocks.push({ type: "tool_calls", toolCalls: [...pendingToolCalls] })
        pendingToolCalls = []
      }
      pendingText += tokenEvent.text
      allContent += tokenEvent.text
    } else if (event.type === "tool_start") {
      const toolEvent = event as ToolStartEvent
      // Flush pending text before adding tool call
      if (pendingText) {
        blocks.push({ type: "text", text: pendingText })
        pendingText = ""
      }
      const tool = mapToolName(toolEvent.name)
      const { summary: detail, title, fullDetail, filePath, filePaths } = getToolDetail(
        toolEvent.name,
        toolEvent.input
      )
      const summary = title ?? (detail ? `${tool}: ${detail}` : tool)
      const fullSummary = fullDetail ? `${tool}: ${fullDetail}` : undefined
      const toolCall: ToolCall = { tool, summary, fullSummary, filePath, filePaths }
      if (tool === "Subagent") toolCall.id = toolEvent.toolCallId
      // Only link a step to a subagent in the same block. If the main agent has
      // written text since, the step stays a normal row below that text.
      toolCall.parentId = pendingToolCalls.find(
        (call) => call.id && call.id === toolEvent.parentToolCallId
      )?.id
      pendingToolCalls.push(toolCall)
      allToolCalls.push(toolCall)
      if (toolEvent.toolCallId) toolCallsById.set(toolEvent.toolCallId, toolCall)
    } else if (event.type === "tool_end") {
      const toolEndEvent = event as ToolEndEvent
      const rawOutput = toolEndEvent.output
      // Parallel calls can finish in any order, so match the output to its call
      // by id. Agents that send no id fall back to the latest call.
      const toolCall = toolEndEvent.toolCallId
        ? toolCallsById.get(toolEndEvent.toolCallId)
        : allToolCalls[allToolCalls.length - 1]
      if (toolCall?.tool === "Subagent") toolCall.done = true
      if (toolCall && rawOutput && rawOutput.trim()) {
        let output = rawOutput.trim()
        if (output.length > TOOL_OUTPUT_MAX_CHARS) {
          output = output.slice(0, TOOL_OUTPUT_MAX_CHARS) + "\n... (output truncated)"
        }
        toolCall.output = output
      }
    }
  }

  // Flush remaining
  if (pendingToolCalls.length > 0) {
    blocks.push({ type: "tool_calls", toolCalls: [...pendingToolCalls] })
  }
  if (pendingText) {
    blocks.push({ type: "text", text: pendingText })
  }

  // Ensure content ends with newline
  if (allContent && !allContent.endsWith("\n")) {
    allContent += "\n"
  }

  return { content: allContent, toolCalls: allToolCalls, contentBlocks: blocks }
}
