// @vitest-environment jsdom

import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ToolCall } from "@/lib/types"
import { ToolCallGroup } from "./ToolCallDisplay"

let root: Root
let container: HTMLElement

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  container = document.body.appendChild(document.createElement("div"))
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

/** The text of a row before and after clicking it. */
async function openRow(tool: ToolCall) {
  await act(async () => root.render(createElement(ToolCallGroup, { toolCalls: [tool] })))
  const closed = container.textContent
  await act(async () => container.querySelector("span")!.click())
  return { closed, opened: [...container.querySelectorAll("pre")].map((block) => block.textContent) }
}

describe("command row", () => {
  it("shows the description, then the command and its output", async () => {
    expect(await openRow({ tool: "Bash", summary: "Run the tests", fullSummary: "Bash: npm test", output: "24 passed" }))
      .toEqual({ closed: "Run the tests", opened: ["$ npm test", "24 passed"] })
  })

  it("shows the command itself when there is no description", async () => {
    expect(await openRow({ tool: "Bash", summary: "Bash: npm test", output: "24 passed" }))
      .toEqual({ closed: "Bash: npm test", opened: ["24 passed"] })
  })
})
