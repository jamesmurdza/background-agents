/**
 * Unit tests for buildSystemPrompt and buildContentBlocks.
 *
 * Pure functions — no mocks needed.
 */
import { describe, it, expect } from "vitest"
import type { Event } from "@background-agents/sdk"
import { buildContentBlocks, buildSystemPrompt } from "./session"
import type { SkillCatalogEntry } from "./session"

describe("buildSystemPrompt", () => {
  const repoPath = "/home/daytona/project"

  it("includes the repo path", () => {
    const prompt = buildSystemPrompt(repoPath)
    expect(prompt).toContain(repoPath)
  })

  it("omits the Agent Skills section when no skills are provided", () => {
    const prompt = buildSystemPrompt(repoPath)
    expect(prompt).not.toContain("Agent Skills")
    expect(prompt).not.toContain("<available_skills>")
  })

  it("omits the Agent Skills section when skills array is empty", () => {
    const prompt = buildSystemPrompt(repoPath, undefined, [])
    expect(prompt).not.toContain("Agent Skills")
    expect(prompt).not.toContain("<available_skills>")
  })

  it("injects <available_skills> catalog when skills are provided", () => {
    const skills: SkillCatalogEntry[] = [
      {
        name: "react-best-practices",
        description: "Enforces React patterns. Use when writing React components.",
        location: `${repoPath}/.agents/skills/react-best-practices/SKILL.md`,
      },
    ]

    const prompt = buildSystemPrompt(repoPath, undefined, skills)
    expect(prompt).toContain("## Agent Skills")
    expect(prompt).toContain("<available_skills>")
    expect(prompt).toContain("<name>react-best-practices</name>")
    expect(prompt).toContain("<description>Enforces React patterns. Use when writing React components.</description>")
    expect(prompt).toContain(`<location>${repoPath}/.agents/skills/react-best-practices/SKILL.md</location>`)
    expect(prompt).toContain("</available_skills>")
  })

  it("includes all skills in the catalog", () => {
    const skills: SkillCatalogEntry[] = [
      {
        name: "react-best-practices",
        description: "Enforces React patterns.",
        location: `${repoPath}/.agents/skills/react-best-practices/SKILL.md`,
      },
      {
        name: "code-review",
        description: "Reviews code for bugs and style.",
        location: `${repoPath}/.agents/skills/code-review/SKILL.md`,
      },
    ]

    const prompt = buildSystemPrompt(repoPath, undefined, skills)
    expect(prompt).toContain("<name>react-best-practices</name>")
    expect(prompt).toContain("<name>code-review</name>")
  })

  it("includes the preview URL section when a pattern is provided", () => {
    const prompt = buildSystemPrompt(repoPath, "https://preview.example.com/{port}")
    expect(prompt).toContain("preview URL")
    expect(prompt).toContain("https://preview.example.com/{port}")
  })

  it("omits the preview URL section when no pattern is provided", () => {
    const prompt = buildSystemPrompt(repoPath)
    expect(prompt).not.toContain("preview URL")
  })

  it("includes both skills catalog and preview URL when both are provided", () => {
    const skills: SkillCatalogEntry[] = [
      {
        name: "my-skill",
        description: "Does something.",
        location: `${repoPath}/.agents/skills/my-skill/SKILL.md`,
      },
    ]

    const prompt = buildSystemPrompt(repoPath, "https://preview.example.com/{port}", skills)
    expect(prompt).toContain("<available_skills>")
    expect(prompt).toContain("preview URL")
  })

  it("includes git rules", () => {
    const prompt = buildSystemPrompt(repoPath)
    expect(prompt).toContain("## Git Rules")
    expect(prompt).toContain("Do not push")
  })

  it("always includes the logs directory section", () => {
    const prompt = buildSystemPrompt(repoPath)
    expect(prompt).toContain("## Logs Directory")
  })

  it("instructs the agent not to use AskUserQuestion and to ask inline instead", () => {
    const prompt = buildSystemPrompt(repoPath)
    expect(prompt).toContain("## Asking the User Questions")
    expect(prompt).toContain("Never use the AskUserQuestion tool")
    expect(prompt).toContain("numbered list of questions")
    expect(prompt).toContain("finish your turn")
  })
})

describe("buildContentBlocks tool output", () => {
  const start = (command: string, toolCallId?: string): Event => ({
    type: "tool_start",
    name: "shell",
    input: { command },
    toolCallId,
  })
  const end = (output: string | undefined, toolCallId?: string): Event => ({
    type: "tool_end",
    output,
    toolCallId,
  })
  const outputs = (events: Event[]) =>
    buildContentBlocks(events).toolCalls.map((t) => [t.summary, t.output])

  it("puts each output on its own call when parallel calls finish out of order", () => {
    const events = [
      start("lint", "a"),
      start("types", "b"),
      start("tests", "c"),
      end("tests output", "c"),
      { type: "token", text: "One done. " } as Event,
      end("lint output", "a"),
      end("types output", "b"),
    ]
    const expected = [
      ["Bash: lint", "lint output"],
      ["Bash: types", "types output"],
      ["Bash: tests", "tests output"],
    ]
    expect(outputs(events)).toEqual(expected)
    // The blocks the chat renders carry the same outputs, not just the flat list.
    const rendered = buildContentBlocks(events).contentBlocks.flatMap((b) =>
      b.type === "tool_calls" ? b.toolCalls.map((t) => [t.summary, t.output]) : []
    )
    expect(rendered).toEqual(expected)
  })

  it("drops an output whose call was never shown instead of guessing a row", () => {
    expect(outputs([start("lint", "a"), end("hidden output", "z")])).toEqual([
      ["Bash: lint", undefined],
    ])
  })

  it("falls back to the latest call when the agent sends no ids", () => {
    expect(outputs([start("lint"), end("lint output"), start("types"), end("types output")])).toEqual([
      ["Bash: lint", "lint output"],
      ["Bash: types", "types output"],
    ])
  })
})

describe("buildContentBlocks commands", () => {
  const row = (input: unknown) => {
    const { summary, fullSummary } = buildContentBlocks([{ type: "tool_start", name: "shell", input } as Event]).toolCalls[0]
    return [summary, fullSummary]
  }

  it("shows what the agent says a command does, and keeps the command", () => {
    expect(row({ command: "npm test", description: " Run the tests " })).toEqual(["Run the tests", "Bash: npm test"])
  })

  it.each([undefined, "", "  ", { text: "Run the tests" }])("shows the command when the description is %j", (description) => {
    expect(row({ command: "npm test", description })).toEqual(["Bash: npm test", undefined])
  })
})

describe("buildContentBlocks subagents", () => {
  const subagent = (description: string, toolCallId?: string): Event => ({
    type: "tool_start",
    name: "subagent",
    input: { description },
    toolCallId,
  })
  const step = (command: string, parentToolCallId: string): Event => ({
    type: "tool_start",
    name: "shell",
    input: { command },
    toolCallId: command,
    parentToolCallId,
  })
  const end = (toolCallId?: string, output?: string): Event => ({ type: "tool_end", toolCallId, output })

  it("links each step to the subagent that ran it", () => {
    const { toolCalls } = buildContentBlocks([
      subagent("Check api", "a"),
      subagent("Check web", "b"),
      step("ls web", "b"),
      step("ls api", "a"),
      end("b", "web report"),
    ])
    expect(toolCalls).toEqual([
      { tool: "Subagent", summary: "Subagent: Check api", id: "a" },
      { tool: "Subagent", summary: "Subagent: Check web", id: "b", done: true, output: "web report" },
      { tool: "Bash", summary: "Bash: ls web", parentId: "b" },
      { tool: "Bash", summary: "Bash: ls api", parentId: "a" },
    ])
  })

  it("marks a subagent done without ids or a report", () => {
    expect(buildContentBlocks([subagent("Check api"), end()]).toolCalls[0].done).toBe(true)
  })

  it("keeps a step visible when the main agent wrote text after starting the subagent", () => {
    const { contentBlocks } = buildContentBlocks([
      subagent("Check api", "a"),
      { type: "token", text: "Meanwhile" } as Event,
      step("ls api", "a"),
    ])
    expect(contentBlocks[2]).toEqual({
      type: "tool_calls",
      toolCalls: [{ tool: "Bash", summary: "Bash: ls api" }],
    })
  })
})
