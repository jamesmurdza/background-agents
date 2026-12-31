import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { Message } from "@/lib/types"
import { MessageBubble } from "./MessageBubble"

const render = (message: Partial<Message>, isStreaming?: boolean) => renderToStaticMarkup(createElement(MessageBubble, {
  message: { id: "m1", role: "user", content: "", timestamp: 0, ...message },
  isStreaming,
}))

describe("user message bubble", () => {
  it("shows only the file list for a message with no text", () => {
    const html = render({ uploadedFiles: ["/home/daytona/uploads/shot.png"] })
    expect(html).toContain("shot.png")
    expect(html).not.toContain("bg-muted")
  })

  it("shows the text and the files together", () => {
    const html = render({ content: "What is this?", uploadedFiles: ["/home/daytona/uploads/shot.png"] })
    expect(html).toContain("What is this?")
    expect(html).toContain("bg-muted")
    expect(html).toContain("shot.png")
  })
})

describe("subagent box", () => {
  const box = (done: boolean, isStreaming: boolean) => render({
    role: "assistant",
    contentBlocks: [{ type: "tool_calls", toolCalls: [
      { tool: "Subagent", summary: "Subagent: Check api", id: "a", ...(done && { done, output: "The report" }) },
      { tool: "Bash", summary: "Bash: first step", parentId: "a", output: "ok" },
      { tool: "Bash", summary: "Bash: latest step", parentId: "a" },
      { tool: "Bash", summary: "Bash: main step" },
    ] }],
  }, isStreaming)

  it("shows the task, the status and the latest step while it works", () => {
    const html = box(false, true)
    expect(html).toContain("Check api")
    expect(html).toContain("Working")
    expect(html).toContain("latest step")
    expect(html).not.toContain("first step")
    expect(html).toContain("main step")
  })

  it.each([
    ["Done", true, true],
    ["Done", true, false],
    ["Stopped", false, false],
  ])("shows %s and folds the steps once it no longer works", (status, done, isStreaming) => {
    const html = box(done, isStreaming)
    expect(html).toContain(status)
    expect(html).not.toContain("Working")
    expect(html).not.toContain("latest step")
    expect(html).toContain("main step")
  })
})
