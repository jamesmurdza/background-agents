import { describe, expect, it } from "vitest"
import {
  buildScheduledRunEmail,
  formatDuration,
  shouldEmailScheduledRun,
  type ScheduledRunEmailInput,
} from "./scheduled-run-email"

function input(overrides: Partial<ScheduledRunEmailInput> = {}): ScheduledRunEmailInput {
  return {
    appUrl: "https://app.example.com",
    jobId: "job1",
    jobName: "Nightly deps",
    repo: "acme/web",
    baseBranch: "main",
    branch: "scheduled/job1/20261218-090000",
    status: "completed",
    error: null,
    startedAt: new Date("2026-12-18T09:00:00Z"),
    completedAt: new Date("2026-12-18T09:04:12Z"),
    commitCount: 2,
    prUrl: "https://github.com/acme/web/pull/42",
    prNumber: 42,
    chatId: "chat1",
    autoDisabled: false,
    ...overrides,
  }
}

describe("buildScheduledRunEmail", () => {
  it("links the chat and PR for a successful run", () => {
    const email = buildScheduledRunEmail(input())
    expect(email.subject).toBe('✅ "Nightly deps" finished on acme/web')
    expect(email.text).toContain("View chat: https://app.example.com/chat/chat1")
    expect(email.text).toContain("View PR #42: https://github.com/acme/web/pull/42")
    expect(email.text).toContain("Duration: 4m 12s")
    expect(email.text).toContain("Commits: 2")
    expect(email.html).toContain('href="https://app.example.com/chat/chat1"')
  })

  it("shows the error and the auto-disable notice for a failed run", () => {
    const email = buildScheduledRunEmail(
      input({ status: "error", error: "Run timed out after 20 minutes", prUrl: null, prNumber: null, autoDisabled: true })
    )
    expect(email.subject).toBe('❌ "Nightly deps" failed on acme/web')
    expect(email.text).toContain("Error: Run timed out after 20 minutes")
    expect(email.text).toContain("has been disabled")
    expect(email.text).toContain("Open job: https://app.example.com/jobs/job1")
    expect(email.text).not.toContain("View PR")
  })

  it("falls back to the job link when the run never got a chat", () => {
    const email = buildScheduledRunEmail(input({ status: "error", error: "boom", chatId: null, prUrl: null }))
    expect(email.text).not.toContain("View chat")
    expect(email.text).toContain("Open job: https://app.example.com/jobs/job1")
  })

  it("escapes user-controlled text in the HTML", () => {
    const email = buildScheduledRunEmail(input({ jobName: '<img src=x onerror="x">', status: "error", error: "<script>" }))
    expect(email.html).not.toContain("<img src=x")
    expect(email.html).not.toContain("<script>")
    expect(email.html).toContain("&lt;img src=x onerror=&quot;x&quot;&gt;")
  })

  it("omits repo details for a repo-less job", () => {
    const email = buildScheduledRunEmail(input({ repo: null, prUrl: null, prNumber: null }))
    expect(email.subject).toBe('✅ "Nightly deps" finished')
    expect(email.text).not.toContain("Repository:")
    expect(email.text).not.toContain("Commits:")
  })
})

describe("formatDuration", () => {
  it("formats seconds, minutes and hours", () => {
    expect(formatDuration(42_000)).toBe("42s")
    expect(formatDuration(252_000)).toBe("4m 12s")
    expect(formatDuration(3_780_000)).toBe("1h 3m")
  })
})

describe("shouldEmailScheduledRun", () => {
  it("honours the account preference", () => {
    expect(shouldEmailScheduledRun("failures", true, "error")).toBe(true)
    expect(shouldEmailScheduledRun("failures", true, "completed")).toBe(false)
    expect(shouldEmailScheduledRun("all", true, "completed")).toBe(true)
    expect(shouldEmailScheduledRun("off", true, "error")).toBe(false)
  })

  it("lets a job opt out regardless of the account preference", () => {
    expect(shouldEmailScheduledRun("all", false, "error")).toBe(false)
  })

  it("never emails for a run that hasn't finished", () => {
    expect(shouldEmailScheduledRun("all", true, "running")).toBe(false)
  })
})
