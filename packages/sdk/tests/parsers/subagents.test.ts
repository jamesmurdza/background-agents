/**
 * A subagent is reported as a "subagent" tool call. CLIs that also report what
 * it does must link each of its steps to that call.
 */
import { describe, it, expect } from "vitest"
import "../../src/agents/index.js"
import { getAgent } from "../../src/core/registry.js"
import type { Event } from "../../src/types/events.js"
import { createContext } from "./helpers.js"

function parse(name: string, lines: unknown[]): Event[] {
  const context = createContext()
  return lines.flatMap((line) => getAgent(name).parse(JSON.stringify(line), context) ?? [])
}

describe("subagents", () => {
  it("claude links a subagent's steps to the call that started it", () => {
    const toolUse = (id: string, name: string, input: object, parent: string | null) => ({
      type: "assistant",
      parent_tool_use_id: parent,
      message: { id: `msg_${id}`, content: [{ type: "tool_use", id, name, input }] },
    })
    expect(parse("claude", [
      toolUse("a", "Agent", { description: "Check api" }, null),
      toolUse("b", "Bash", { command: "ls" }, "a"),
      toolUse("c", "Bash", { command: "pwd" }, null),
    ])).toMatchObject([
      { name: "subagent", toolCallId: "a", parentToolCallId: undefined, input: { description: "Check api" } },
      { name: "shell", toolCallId: "b", parentToolCallId: "a" },
      { name: "shell", toolCallId: "c", parentToolCallId: undefined },
    ])
  })

  it("copilot links a subagent's steps and leaves its text out of the answer", () => {
    const start = (toolCallId: string, toolName: string, args: object, agentId?: string) =>
      ({ type: "tool.execution_start", agentId, data: { toolCallId, toolName, arguments: args } })
    const text = (deltaContent: string, agentId?: string) =>
      ({ type: "assistant.message_delta", agentId, data: { messageId: deltaContent, deltaContent } })
    expect(parse("copilot", [
      start("a", "task", { description: "Check api" }),
      { type: "subagent.started", agentId: "agent-1", data: { toolCallId: "a" } },
      start("b", "bash", { command: "ls" }, "agent-1"),
      text("report", "agent-1"),
      { type: "assistant.message", agentId: "agent-1", data: { messageId: "report", content: "report" } },
      start("c", "bash", { command: "pwd" }),
      text("answer"),
    ])).toMatchObject([
      { name: "subagent", toolCallId: "a", parentToolCallId: undefined, input: { description: "Check api" } },
      { name: "shell", toolCallId: "b", parentToolCallId: "a" },
      { name: "shell", toolCallId: "c", parentToolCallId: undefined },
      { type: "token", text: "answer" },
    ])
  })

  it("copilot ends a background subagent when it finishes, not when it starts", () => {
    const data = { toolCallId: "a" }
    expect(parse("copilot", [
      { type: "tool.execution_start", data: { ...data, toolName: "task", arguments: { description: "Check api" } } },
      { type: "subagent.started", agentId: "agent-1", data: { ...data, executionMode: "background" } },
      { type: "tool.execution_complete", data: { ...data, result: { content: "Agent started in background" } } },
      { type: "assistant.message", data: { messageId: "m", content: "Waiting" } },
      { type: "subagent.completed", agentId: "agent-1", data },
    ])).toMatchObject([
      { type: "tool_start", name: "subagent" },
      { type: "token", text: "Waiting" },
      { type: "tool_end", toolCallId: "a" },
    ])
  })

  const input = { description: "Check api", prompt: "Look at packages/api" }
  const taskPart = { type: "tool_use", part: { type: "tool", tool: "task", callID: "a", state: { status: "completed", input, output: "done" } } }
  it.each([
    ["kimi", { role: "assistant", tool_calls: [{ type: "function", id: "a", function: { name: "Agent", arguments: JSON.stringify(input) } }] }],
    ["opencode", taskPart],
    ["kilo", taskPart],
  ])("%s reports a subagent with its task", (name, line) => {
    expect(parse(name, [line])[0]).toMatchObject({ type: "tool_start", name: "subagent", input })
  })
})
