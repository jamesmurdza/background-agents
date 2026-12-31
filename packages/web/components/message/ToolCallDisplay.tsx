"use client"

import { useState } from "react"
import { Bot, ChevronDown, ChevronRight, Terminal, FileText, Search, LucideIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import type { ContentBlock, ToolCall } from "@/lib/types"

// =============================================================================
// Tool Call Display Components
// =============================================================================

/** Get the appropriate icon for a tool */
function getToolIcon(toolName: string): LucideIcon {
  switch (toolName) {
    case "Bash":
      return Terminal
    case "Read":
    case "Edit":
    case "Write":
      return FileText
    case "Glob":
    case "Grep":
      return Search
    default:
      return Terminal
  }
}

/** Merge consecutive tool_calls blocks into single groups */
export function mergeConsecutiveToolCalls(blocks: ContentBlock[]): ContentBlock[] {
  const result: ContentBlock[] = []
  let currentToolCalls: ToolCall[] = []

  for (const block of blocks) {
    if (block.type === "tool_calls") {
      // Accumulate tool calls
      currentToolCalls.push(...block.toolCalls)
    } else {
      // Flush accumulated tool calls before adding text
      if (currentToolCalls.length > 0) {
        result.push({ type: "tool_calls", toolCalls: currentToolCalls })
        currentToolCalls = []
      }
      result.push(block)
    }
  }

  // Flush any remaining tool calls
  if (currentToolCalls.length > 0) {
    result.push({ type: "tool_calls", toolCalls: currentToolCalls })
  }

  return result
}

/** Split a tool summary like "Write: hello.html" into a prefix + clickable
 *  detail. Falls back to linking the whole summary when there's no colon. */
function splitToolSummary(summary: string): { prefix: string; linkText: string } {
  const idx = summary.indexOf(": ")
  if (idx < 0) return { prefix: "", linkText: summary }
  return { prefix: summary.slice(0, idx + 2), linkText: summary.slice(idx + 2) }
}

// =============================================================================
// Tool Call Group (shows all tool calls together in unified block)
// =============================================================================

interface ToolCallGroupProps {
  toolCalls: ToolCall[]
  /** Show this subagent's steps instead of the main agent's calls. */
  parentId?: string
  isStreaming?: boolean
  onOpenFile?: (filePath: string) => void
  isMobile?: boolean
}

export function ToolCallGroup({ parentId, ...group }: ToolCallGroupProps) {
  const { isMobile = false, onOpenFile } = group
  const toolCalls = group.toolCalls.filter((tool) => tool.parentId === parentId)
  if (toolCalls.length === 0) return null

  return (
    <div>
      {toolCalls.map((tool, index) => {
        const key = `${tool.tool}-${tool.summary}-${index}`
        return tool.tool === "Subagent"
          ? <SubagentBox key={key} tool={tool} {...group} />
          : <ToolCallRow key={key} tool={tool} isMobile={isMobile} onOpenFile={onOpenFile} />
      })}
    </div>
  )
}

/** A subagent's task and status, with the steps it ran inside. */
function SubagentBox({ tool, ...group }: ToolCallGroupProps & { tool: ToolCall }) {
  const { toolCalls, isStreaming, isMobile, onOpenFile } = group
  const [expanded, setExpanded] = useState(false)
  const steps = toolCalls.filter((step) => tool.id && step.parentId === tool.id)
  const canExpand = steps.length > 0 || !!tool.output
  const working = isStreaming && !tool.done
  const Chevron = expanded ? ChevronDown : ChevronRight
  const iconSize = isMobile ? "h-4 w-4" : "h-3 w-3"

  return (
    <div data-testid="subagent" className={cn("py-1 text-muted-foreground", isMobile ? "text-sm" : "text-[13px]")}>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={!canExpand}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="flex min-w-0 items-center gap-1.5 rounded-md border border-border px-2 py-0.5 enabled:cursor-pointer enabled:hover:bg-accent"
        >
          <Bot className={cn("shrink-0", iconSize)} />
          <span className="truncate text-foreground">{splitToolSummary(tool.summary).linkText}</span>
          {canExpand && <Chevron className={cn("shrink-0", iconSize)} />}
        </button>
        <span className="shrink-0 italic">{tool.done ? "Done" : working ? "Working" : "Stopped"}</span>
      </div>

      {/* The latest step, so it's clear what the subagent is doing */}
      {working && !expanded && steps.length > 0 && (
        <div className="relative ml-7 before:absolute before:-left-4 before:top-0 before:h-3 before:w-2.5 before:rounded-bl before:border-b before:border-l before:border-border">
          <ToolCallRow key={steps.length} tool={steps[steps.length - 1]} isMobile={isMobile} onOpenFile={onOpenFile} />
        </div>
      )}

      {expanded && (
        <div className={cn("mt-1 pl-3 border-l-2 border-border", isMobile ? "ml-5" : "ml-4")}>
          {steps.length > 0 && <ToolCallGroup {...group} parentId={tool.id} />}
          {tool.output && (
            <pre className={cn(
              "mt-1 font-mono whitespace-pre-wrap overflow-x-auto max-w-full mobile-scroll",
              isMobile ? "text-xs max-h-64" : "text-[11px] max-h-48"
            )}>
              {tool.output}
            </pre>
          )}
        </div>
      )}
    </div>
  )
}

// =============================================================================
// Individual tool call row within the group
// =============================================================================

interface ToolCallRowProps {
  tool: ToolCall
  isMobile?: boolean
  onOpenFile?: (filePath: string) => void
}

function ToolCallRow({ tool, isMobile = false, onOpenFile }: ToolCallRowProps) {
  const [expanded, setExpanded] = useState(false)
  const Icon = getToolIcon(tool.tool)
  const hasOutput = !!tool.output
  // Server only sets fullSummary when the row doesn't show the whole command
  // or path, so its presence alone means there's more text to reveal.
  const hasFullSummary = !!tool.fullSummary
  const canExpand = hasOutput || hasFullSummary
  const hasFileLink = !!(tool.filePath && onOpenFile)

  const handleRowClick = () => {
    if (hasFileLink) return // filename has its own click handler
    if (canExpand) setExpanded(!expanded)
  }

  // Summaries from the agent typically look like "Write: hello.html" — when
  // we have a file link, only the part after the tool prefix should be the
  // clickable link, not the entire row text.
  const { prefix, linkText } = splitToolSummary(tool.summary)

  const openFile = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (tool.filePath && onOpenFile) onOpenFile(tool.filePath)
  }

  return (
    <div
      onClick={handleRowClick}
      className={cn(
        isMobile ? "py-1" : "py-0.5",
        canExpand && !hasFileLink && "cursor-pointer"
      )}
    >
      {/* Tool call header */}
      <div className={cn(
        "flex items-center gap-1.5 text-muted-foreground transition-colors",
        isMobile ? "text-sm" : "text-[13px]",
        canExpand && !hasFileLink && "hover:text-foreground"
      )}>
        <Icon className={cn("shrink-0", isMobile ? "h-4 w-4" : "h-3 w-3")} />
        <span className="truncate" title={tool.fullSummary ?? tool.summary}>
          {hasFileLink ? (
            <>
              {prefix}
              <span
                onClick={openFile}
                className="underline decoration-dotted underline-offset-2 cursor-pointer hover:text-foreground"
              >
                {linkText}
              </span>
            </>
          ) : (
            tool.summary
          )}
        </span>
        {canExpand && !hasFileLink && (
          expanded ? (
            <ChevronDown className={cn("shrink-0", isMobile ? "h-4 w-4" : "h-3 w-3")} />
          ) : (
            <ChevronRight className={cn("shrink-0", isMobile ? "h-4 w-4" : "h-3 w-3")} />
          )
        )}
      </div>

      {/* Full command + tool output - block quote style with left border */}
      {expanded && (hasFullSummary || tool.output) && (
        <div className={cn(
          "mt-1.5 pl-3 border-l-2 border-border",
          isMobile ? "ml-5" : "ml-4"
        )}>
          {hasFullSummary && (
            <pre className={cn(
              "font-mono whitespace-pre-wrap overflow-x-auto max-w-full mobile-scroll text-muted-foreground",
              isMobile ? "text-xs max-h-64" : "text-[11px] max-h-48"
            )}>
              {tool.tool === "Bash" ? `$ ${splitToolSummary(tool.fullSummary!).linkText}` : tool.fullSummary}
            </pre>
          )}
          {tool.output && (
            <pre className={cn(
              "font-mono whitespace-pre-wrap overflow-x-auto max-w-full mobile-scroll text-muted-foreground",
              hasFullSummary && "mt-2",
              isMobile ? "text-xs max-h-64" : "text-[11px] max-h-48"
            )}>
              {tool.output}
            </pre>
          )}
        </div>
      )}
    </div>
  )
}
