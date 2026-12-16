import { createElement, createRef } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { Chat, Agent } from "@/lib/types"
import type { GitContextValue } from "@/lib/contexts/GitContext"
import { TURN_SECRETS_UNAVAILABLE_MESSAGE } from "@/lib/secrets-failure"
import { ChatMessageList } from "./ChatMessageList"

function renderWarning(uncommittedFilesCount: number, isNewRepo = false, overrides: Partial<Chat> = {}, git: Partial<GitContextValue> = {}) {
  const chat = {
    id: "chat-1",
    repo: isNewRepo ? "__new__" : "owner/repo",
    baseBranch: "main",
    branch: "fix/example",
    sandboxId: null,
    sessionId: null,
    displayName: "Example",
    messages: [],
    createdAt: 0,
    updatedAt: 0,
    status: "ready",
    uncommittedFilesCount,
    ...overrides,
  } as Chat
  return renderToStaticMarkup(createElement(ChatMessageList, {
    chat,
    isMobile: false,
    isRunning: chat.status === "running" || !!chat.queuedMessages?.length,
    isCreating: chat.status === "creating",
    isNewRepo,
    git: git as GitContextValue,
    onSendMessage: () => {},
    onOpenChanges: () => {},
    onCreateRepo: () => {},
    onReload: () => {},
    onResumeQueue: () => {},
    onChooseModel: () => {},
    currentAgent: "opencode" as Agent,
    currentModel: "test",
    planModeEnabled: false,
    messagesContainerRef: createRef<HTMLDivElement>(),
    messagesEndRef: createRef<HTMLDivElement>(),
    onScroll: () => {},
    userHasScrolledUp: false,
    onScrollToBottom: () => {},
  }))
}

describe("uncommitted file warning", () => {
  it("appears in a GitHub chat with uncommitted files", () => {
    const html = renderWarning(2)
    expect(html).toContain('data-testid="uncommitted-files-warning"')
    expect(html).toContain("You have 2 uncommitted files")
    expect(html).toContain(">Review</button>")
    expect(html).toContain(">commit</button> them.")
  })

  it("singularizes the count when there is exactly one file", () => {
    const html = renderWarning(1)
    expect(html).toContain("You have 1 uncommitted file.")
    expect(html).toContain(">commit</button> it.")
  })

  it("disappears when the authoritative chat count clears", () => {
    expect(renderWarning(0)).not.toContain("uncommitted-files-warning")
  })

  it("stays hidden for a truly empty new repo — nothing uncommitted and no commits yet", () => {
    expect(renderWarning(0, true)).not.toContain("uncommitted-files-warning")
  })

  it("offers to create a repo instead of committing when there is no linked repo", () => {
    const html = renderWarning(2, true)
    expect(html).toContain('data-testid="uncommitted-files-warning"')
    expect(html).toContain("Your changes will be lost unless you commit them.")
    expect(html).toContain('data-testid="uncommitted-files-create-repo"')
    expect(html).toContain(">Create a repo</button>")
    expect(html).not.toContain(">commit</button>")
  })

  it("also offers to review changes from the no-repo banner when onOpenChanges is provided", () => {
    const html = renderWarning(2, true)
    expect(html).toContain('data-testid="uncommitted-files-no-repo-review"')
    expect(html).toContain(">review your changes</button>")
  })

  it("shows the no-repo banner for a single file too", () => {
    const html = renderWarning(1, true)
    expect(html).toContain('data-testid="uncommitted-files-warning"')
  })

  it("shows the no-repo banner with nothing uncommitted when there are commits — those still only live in the sandbox", () => {
    const html = renderWarning(0, true, { hasCommits: true })
    expect(html).toContain('data-testid="uncommitted-files-warning"')
    expect(html).toContain("Your changes will be lost unless you commit them.")
    expect(html).toContain('data-testid="uncommitted-files-create-repo"')
  })
})

describe("force-push failure banner", () => {
  const forcePushMessage = {
    id: "push-fail", role: "assistant" as const, content: "Push failed: non-fast-forward. You can force push to overwrite the remote history.",
    timestamp: 1, messageType: "git-operation" as const, isError: true, metadata: { action: "force-push" as const },
  }

  it("shows an amber banner (matching the uncommitted-files one) with a force-push action, instead of the inline git-operation message", () => {
    const html = renderWarning(0, false, { messages: [forcePushMessage] })
    expect(html).toContain('data-testid="force-push-warning"')
    expect(html).toContain("Push failed: non-fast-forward.")
    expect(html).toContain(">Force push</button> to overwrite the remote history.")
    // Not also rendered inline as a normal assistant message.
    expect(html).not.toContain('data-message-id="push-fail"')
  })

  it("disables itself while a git action is in flight", () => {
    const html = renderWarning(0, false, { messages: [forcePushMessage] }, { actionLoading: true })
    expect(html).toContain('data-testid="force-push-warning"')
    expect(html).toContain("pointer-events-none")
    expect(html).toContain(">Force pushing…</button>")
    expect(html).toMatch(/data-testid="force-push-action"[^>]*disabled/)
  })
})

describe("conflict banner", () => {
  it("shows a merge-conflict banner with resolve and abort actions", () => {
    const html = renderWarning(0, false, {}, {
      rebaseConflict: { inRebase: false, inMerge: true, conflictedFiles: ["a.ts", "b.ts"] },
    })
    expect(html).toContain('data-testid="conflict-warning"')
    expect(html).toContain("A merge conflict is in progress (2 files).")
    expect(html).toContain(">Resolve</button>")
    expect(html).toContain(">abort</button>")
  })

  it("labels a rebase conflict distinctly and singularizes a single file", () => {
    const html = renderWarning(0, false, {}, {
      rebaseConflict: { inRebase: true, inMerge: false, conflictedFiles: ["a.ts"] },
    })
    expect(html).toContain("A rebase conflict is in progress (1 file).")
  })

  it("hides when there is no conflict in progress", () => {
    const html = renderWarning(0, false, {}, {
      rebaseConflict: { inRebase: false, inMerge: false, conflictedFiles: [] },
    })
    expect(html).not.toContain('data-testid="conflict-warning"')
  })
})

describe("rebase-suggestion banner", () => {
  const suggestion = {
    id: "rebase-suggest", role: "assistant" as const, content: 'Merge conflict with "main".',
    timestamp: 1, messageType: "git-operation" as const, isError: true,
    metadata: { action: "rebase" as const }, linkBranch: "main",
  }

  it("shows a banner pointing at rebase instead of the inline git-operation message", () => {
    const html = renderWarning(0, false, { messages: [suggestion] })
    expect(html).toContain('data-testid="rebase-suggestion"')
    expect(html).toContain('Merge conflict with "main".')
    expect(html).toContain(">Rebase</button>")
    expect(html).toContain('onto "main" before merging.')
    // Not also rendered inline as a normal assistant message.
    expect(html).not.toContain('data-message-id="rebase-suggest"')
  })

  it("only shows the most recent suggestion when more than one is outstanding", () => {
    const older = { ...suggestion, id: "older", content: 'Merge conflict with "dev".', linkBranch: "dev" }
    const html = renderWarning(0, false, { messages: [older, suggestion] })
    expect(html.match(/data-testid="rebase-suggestion"/g)).toHaveLength(1)
    expect(html).toContain('Merge conflict with "main".')
    expect(html).not.toContain('Merge conflict with "dev".')
  })

  it("disables itself while a git action is in flight", () => {
    const html = renderWarning(0, false, { messages: [suggestion] }, { actionLoading: true })
    expect(html).toContain('data-testid="rebase-suggestion"')
    expect(html).toContain("pointer-events-none")
    expect(html).toContain(">Rebasing…</button>")
    expect(html).toMatch(/data-testid="rebase-suggestion-action"[^>]*disabled/)
  })
})

describe("chat execution presentation", () => {
  it.each([false, true])("offers model selection without replaying an unsupported turn (persisted=%s)", persisted => {
    const reason = "400 invalid_request_error: The model is not supported. private-provider-detail"
    const html = renderWarning(0, false, { status: "error", errorMessage: persisted ? undefined : reason,
      messages: [
        { id: "user", role: "user", content: "Keep my prompt", timestamp: 1 },
        { id: "reply", role: "assistant", content: "", timestamp: 2, ...(persisted ? { metadata: { turnFinalization: {
          state: "error", executionStopped: true, assistantMessageId: "reply", backgroundSessionId: "run", reason,
        } } } : {}) },
      ],
      queuedMessages: [{ id: "next", content: "Wait for me" }],
      recoverableAssistantMessageId: "reply",
    })
    expect(html).toContain("This model is not supported in this session.")
    expect(html).toContain(">Choose model</button>")
    expect(html).toContain("Keep my prompt")
    expect(html).toContain("Wait for me")
    expect(html).not.toContain("private-provider-detail")
    expect(html).not.toContain(">Retry</button>")
    expect(html).not.toContain(">Skip to queued prompts</button>")
  })
  it.each([[1, false], [2, true]])("offers Retry for a send refused for its secrets, and Report after %i failures: %s", (count, report) => {
    const html = renderWarning(0, false, {
      status: "error", errorKind: "secrets", secretsFailureCount: count, failedSendMessageId: "user",
      errorMessage: "Couldn't set up the secure key proxy for this sandbox.",
      messages: [{ id: "user", role: "user", content: "Please reply", timestamp: 1 }],
    })
    expect(html).toContain("Couldn&#x27;t set up the secure key proxy for this sandbox.")
    expect(html).toContain(">Retry</button>")
    expect(html.includes('data-testid="chat-error-report"')).toBe(report)
    if (report) expect(html).toContain("/issues/new?template=bug_report.md")
  })
  it("offers a report for repeated Claude proxy failures after reloading the chat", () => {
    const messages = [1, 2].flatMap((attempt) => {
      const assistantMessageId = `assistant-${attempt}`
      return [
        { id: `user-${attempt}`, role: "user" as const, content: "Please reply", timestamp: attempt * 2 },
        { id: assistantMessageId, role: "assistant" as const, content: "", timestamp: attempt * 2 + 1, metadata: {
          turnFinalization: {
            state: "error" as const, executionStopped: true, assistantMessageId,
            backgroundSessionId: `session-${attempt}`, reason: TURN_SECRETS_UNAVAILABLE_MESSAGE,
          },
        } },
      ]
    })
    const html = renderWarning(0, false, { status: "error", messages })
    expect(html).toContain(">Retry</button>")
    expect(html).toContain('data-testid="chat-error-report"')
  })
  it("explains a confirmed provider timeout after refresh without exposing raw logs", () => {
    const html = renderWarning(0, false, { status: "error", messages: [
      { id: "user", role: "user", content: "Please reply", timestamp: 1 },
      { id: "reply", role: "assistant", content: "", timestamp: 2, metadata: { turnFinalization: {
        state: "error", executionStopped: true, assistantMessageId: "reply", backgroundSessionId: "run",
        reason: "ProviderHeaderTimeoutError: Provider response headers timed out after 300000ms secret-log",
      } } },
    ] })
    expect(html).toContain("The model provider did not respond in time.")
    expect(html).not.toContain("secret-log")
    expect(html).toContain(">Retry</button>")
  })
  it("keeps partial provider output and offers Continue rather than replaying it", () => {
    const html = renderWarning(0, false, { status: "error", messages: [
      { id: "user", role: "user", content: "Please reply", timestamp: 1 },
      { id: "reply", role: "assistant", content: "Already generated output", timestamp: 2, metadata: { turnFinalization: {
        state: "error", executionStopped: true, assistantMessageId: "reply", backgroundSessionId: "run",
        reason: "ProviderHeaderTimeoutError: Provider response headers timed out",
      } } },
    ] })
    expect(html).toContain("Already generated output")
    expect(html).toContain(">Continue</button>")
    expect(html).not.toContain(">Retry</button>")
  })
  it.each(["", "partial answer"])("uses the failed assistant output, not the cron notice, to choose recovery for %j", content => {
    const html = renderWarning(0, false, { status: "error", messages: [
      { id: "user", role: "user", content: "Please reply", timestamp: 1 },
      { id: "reply", role: "assistant", content, timestamp: 2, metadata: { turnFinalization: {
        state: "error", executionStopped: true, assistantMessageId: "reply", backgroundSessionId: "run",
        reason: "ProviderModelNotFoundError: model is not available",
      } } },
      { id: "reply:error", role: "assistant", content: "Agent stopped", timestamp: 3, isError: true },
    ] })
    expect(html).toContain("This model is no longer available. Choose another model before retrying.")
    expect(html).toContain(content ? ">Continue</button>" : ">Retry</button>")
    expect(html).not.toContain("The last run stopped before it finished.")
  })
  it("shows a cron-stopped run once, in the banner, and keeps the notice in history afterwards", () => {
    const stopped = [
      { id: "user", role: "user", content: "Please reply", timestamp: 1 },
      { id: "reply", role: "assistant", content: "partial answer", timestamp: 2, metadata: { turnFinalization: {
        state: "error", executionStopped: true, assistantMessageId: "reply", backgroundSessionId: "run",
        reason: "Ran out of credits mid-run",
      } } },
      { id: "reply:error", role: "assistant", content: "Agent stopped: Ran out of credits mid-run", timestamp: 3, isError: true },
    ] as Chat["messages"]
    const failed = renderWarning(0, false, { status: "error", messages: stopped })
    expect(failed).toContain('data-testid="chat-error-banner"')
    expect(failed.match(/Ran out of credits mid-run/g)).toHaveLength(1)
    expect(failed).not.toContain("Agent stopped:")

    const later = renderWarning(0, false, { status: "ready", messages: [
      ...stopped,
      { id: "next", role: "user", content: "Try again", timestamp: 4 },
      { id: "next-reply", role: "assistant", content: "Done", timestamp: 5 },
    ] })
    expect(later).toContain("Agent stopped: Ran out of credits mid-run")
    expect(later).not.toContain('data-testid="chat-error-banner"')
  })
  it("shows a time limit as a normal stop, in the banner and later in history", () => {
    const stopped = [
      { id: "user", role: "user", content: "Please reply", timestamp: 1 },
      { id: "reply", role: "assistant", content: "partial answer", timestamp: 2, metadata: { turnFinalization: {
        state: "error", executionStopped: true, assistantMessageId: "reply", backgroundSessionId: "run",
        reason: "Run exceeded 25 minute limit",
      } } },
      { id: "reply:error", role: "assistant", content: "Agent stopped: Run exceeded 25 minute limit", timestamp: 3, isError: true },
    ] as Chat["messages"]
    const html = renderWarning(0, false, { status: "error", messages: stopped })
    expect(html.match(/The agent reached the 25-minute limit\./g)).toHaveLength(1)
    expect(html).toContain(">Continue</button>")
    expect(html).not.toContain("text-destructive")

    const later = renderWarning(0, false, { status: "ready", messages: [
      ...stopped, { id: "next", role: "user", content: "Continue", timestamp: 4 },
    ] })
    expect(later).toContain("The agent reached the 25-minute limit.")
    expect(later).not.toContain("text-red-500")

    // With prompts waiting, the stopped run can be finished first or skipped.
    const queued = renderWarning(0, false, { status: "error", messages: stopped, recoverableAssistantMessageId: "reply",
      queuedMessages: [{ id: "later", content: "Later prompt" }] } as Partial<Chat>)
    expect(queued).toContain(">Continue</button>")
    expect(queued).toContain(">Skip to queued prompts</button>")
    expect(html).not.toContain("Skip to queued prompts")
  })
  it("shows the error banner above warning banners", () => {
    const html = renderWarning(2, true, { status: "error", errorMessage: "Agent process exited without completing" })
    expect(html.indexOf('data-testid="chat-error-banner"')).toBeGreaterThan(-1)
    expect(html.indexOf('data-testid="chat-error-banner"')).toBeLessThan(html.indexOf('data-testid="uncommitted-files-warning"'))
  })
  it.each(["", "partial answer"])("offers Reload for a stopped run only when it saved output (%j)", content => {
    const html = renderWarning(0, false, { status: "error", messages: [
      { id: "user", role: "user", content: "Please reply", timestamp: 1 },
      { id: "reply", role: "assistant", content, timestamp: 2 },
      { id: "reply:error", role: "assistant", content: "Agent stopped: process exited", timestamp: 3, isError: true },
    ] })
    expect(html).toContain("The last run stopped before it finished.")
    expect(html).toContain(content ? ">Reload</button>" : ">Retry</button>")
  })
  it("offers to skip to queued prompts only for a server-confirmed terminal error", () => {
    const failed = { status: "error", recoverableAssistantMessageId: "failed-reply",
      queuedMessages: [{ id: "later", content: "Later prompt" }],
    } as Partial<Chat>
    expect(renderWarning(0, false, failed)).toContain(">Skip to queued prompts</button>")
    expect(renderWarning(0, false, { ...failed, recoverableAssistantMessageId: undefined })).not.toContain("Skip to queued prompts")
    expect(renderWarning(0, false, { ...failed, status: "disconnected" })).not.toContain("Skip to queued prompts")
  })
  it("shows persisted failure without client-only error text and keeps later prompts waiting", () => {
    const html = renderWarning(0, false, { status: "error", queuePaused: false,
      messages: [{ id: "failed-user", role: "user", content: "First prompt", timestamp: 1 }],
      queuedMessages: [{ id: "later", content: "Later prompt", sendImmediately: true }],
    })
    expect(html).toContain('data-testid="chat-error-banner"')
    expect(html).toContain("The last run stopped before it finished.")
    expect(html).toContain(">Reload</button>")
    expect(html).toContain("Later prompt")
    expect(html).not.toContain("Starting")
    expect(html).not.toContain("animate-pulse")
  })
  it("offers Retry, not Reload, for a message that failed to send ahead of the queue", () => {
    const html = renderWarning(0, false, { status: "error", errorMessage: "Failed to fetch", failedSendMessageId: "unsent",
      messages: [{ id: "unsent", role: "user", content: "Use blue", timestamp: 1 }],
      queuedMessages: [{ id: "later", content: "Later prompt" }],
    })
    expect(html).toContain("Failed to fetch")
    expect(html).toContain(">Retry</button>")
    expect(html).not.toContain(">Reload</button>")
  })
  it("keeps the error in its queue row with room to scroll past it", () => {
    const html = renderWarning(0, false, { queuePaused: true,
      queuedMessages: [{ id: "failed", content: "Queued prompt", lastError: TURN_SECRETS_UNAVAILABLE_MESSAGE }],
    })
    const queue = html.slice(html.indexOf('data-testid="prompt-queue"'))
    expect(queue).toContain("Queued prompt")
    expect(queue).toContain("Paused: Couldn&#x27;t set up the secure key proxy")
    expect(queue).not.toContain("-mb-4")
    expect(html).not.toContain('data-testid="chat-error-banner"')
  })
  it("shows one loader during startup without marking an old reply as streaming", () => {
    const html = renderWarning(0, false, {
      status: "creating",
      messages: [{ id: "old", role: "assistant", content: "Previous reply", timestamp: 1 }],
      queuedMessages: [{ id: "pending", content: "Next prompt" }],
    })
    expect(html.match(/animate-pulse/g)).toHaveLength(1)
  })

  it.each([true, false])("renders an idle submission with one loader and no extra progress label (pendingSync=%s)", (pendingSync) => {
    const html = renderWarning(0, false, {
      messages: [{ id: "old", role: "assistant", content: "Previous reply", timestamp: 1 }],
      queuedMessages: [{ id: "pending", content: "Next prompt", pendingSync }],
    })
    expect(html).toContain('data-testid="user-message"')
    expect(html).not.toContain("Saving to queue")
    expect(html.match(/data-testid="user-message"/g)).toHaveLength(1)
    expect(html.match(/animate-pulse/g)).toHaveLength(1)
    expect(html).not.toContain("Sending…")
    expect(html).not.toContain("Starting…")
  })
})
