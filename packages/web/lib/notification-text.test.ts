import { describe, it, expect } from "vitest"
import { buildCompletionNotificationText } from "./notification-text"

describe("buildCompletionNotificationText", () => {
  it("titles a failure 'Agent failed' and ignores push (failures don't push)", () => {
    const { title, body } = buildCompletionNotificationText({
      status: "error",
      finished: true,
      chatName: "fix-bug",
    })
    expect(title).toBe("Agent failed")
    expect(body).toBe('"fix-bug" stopped with an error.')
  })

  it("titles a plain finish 'Agent finished'", () => {
    const { title, body } = buildCompletionNotificationText({
      status: "completed",
      finished: true,
    })
    expect(title).toBe("Agent finished")
    expect(body).toBe("Your agent finished its turn.")
  })

  it("titles a commit-only notification 'New push' when finished is false", () => {
    const { title, body } = buildCompletionNotificationText({
      status: "completed",
      finished: false,
      chatName: "fix-bug",
      push: { branch: "main", commits: 2, commitSha: "abc123" },
    })
    expect(title).toBe("New push")
    expect(body).toBe('2 commits pushed to "fix-bug" (abc123)')
  })

  it("combines finished + push into a single notification", () => {
    const { title, body } = buildCompletionNotificationText({
      status: "completed",
      finished: true,
      chatName: "fix-bug",
      push: { branch: "main", commits: 1, commitSha: "abc123" },
    })
    expect(title).toBe("Agent finished")
    expect(body).toBe('"fix-bug" finished its turn. · 1 commit pushed to "fix-bug" (abc123)')
  })

  it("falls back to repo@branch when there's no chat name", () => {
    const { body } = buildCompletionNotificationText({
      status: "completed",
      finished: false,
      push: { repo: "acme/widgets", branch: "main", commits: 0 },
    })
    expect(body).toBe("Changes pushed to acme/widgets@main")
  })
})
