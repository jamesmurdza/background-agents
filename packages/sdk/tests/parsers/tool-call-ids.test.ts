/**
 * Tool results can arrive in a different order than the calls that produced
 * them, so every parser that reports them separately must pass on the CLI's
 * tool call id. Replays captured output from each CLI.
 */
import { describe, it, expect } from "vitest"
import "../../src/agents/index.js"
import { getAgent } from "../../src/core/registry.js"
import type { ToolEndEvent, ToolStartEvent } from "../../src/types/events.js"
import { createContext, parseFixtureEvents } from "./helpers.js"

describe("tool call ids", () => {
  it.each([
    ["claude", "claude.jsonl"],
    ["codex", "codex.jsonl"],
    ["droid", "droid.jsonl"],
    ["eliza", "eliza.jsonl"],
    ["gemini", "gemini.jsonl"],
    ["kimi", "kimi.jsonl"],
    ["pi", "pi-gemini.jsonl"],
  ])("%s links each tool result to its call", (name, fixture) => {
    const agent = getAgent(name)
    const context = createContext()
    const events = parseFixtureEvents(fixture, (line) => agent.parse(line, context))
    const starts = events.filter((e): e is ToolStartEvent => e.type === "tool_start")
    const ends = events.filter((e): e is ToolEndEvent => e.type === "tool_end")

    expect(ends.length).toBeGreaterThan(0)
    const startIds = starts.map((e) => e.toolCallId)
    for (const end of ends) {
      expect(end.toolCallId).toBeTruthy()
      expect(startIds).toContain(end.toolCallId)
    }
  })
})
