// @vitest-environment jsdom

import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Chat } from "@/lib/types"
import type { UseGitDialogsResult } from "./types"

const mocks = vi.hoisted(() => ({ git: vi.fn(), fetch: vi.fn() }))
vi.mock("./api", () => ({ callSandboxGit: mocks.git }))

import { useGitDialogs } from "./useGitDialogs"

function makeChat(id: string): Chat {
  return {
    id, repo: `owner/repo-${id}`, branch: `agent/${id}`, baseBranch: "main",
    sandboxId: `sandbox-${id}`, sessionId: null, displayName: id,
    messages: [], createdAt: 0, updatedAt: 0, status: "ready",
  }
}

const CHAT_A = makeChat("a")
const CHAT_B = makeChat("b")
let root: Root
let dialogs: UseGitDialogsResult

function Probe({ chat }: { chat: Chat | null }) {
  dialogs = useGitDialogs({ chat, chats: [CHAT_A, CHAT_B], updateChatById: vi.fn() })
  return null
}

async function renderChat(chat: Chat | null) {
  await act(async () => root.render(createElement(Probe, { chat })))
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal("fetch", mocks.fetch)
  mocks.fetch.mockImplementation(async () => Response.json({ branches: [{ name: "main" }, { name: "target" }] }))
  mocks.git.mockResolvedValue({ ok: true, status: 200, data: {} })
  root = createRoot(document.createElement("div"))
})

afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

describe("git dialog chat ownership", () => {
  it.each(["setMergeOpen", "setRebaseOpen", "setPROpen", "setSquashOpen"] as const)(
    "%s closes on navigation and ignores delayed opens from the previous selection",
    async (setter) => {
      await renderChat(CHAT_A)
      const delayedOpen = dialogs[setter]
      await act(async () => delayedOpen(true))
      await renderChat(CHAT_B)
      await act(async () => delayedOpen(true))

      expect([dialogs.mergeOpen, dialogs.rebaseOpen, dialogs.prOpen, dialogs.squashOpen]).toEqual([false, false, false, false])

      // Returning to the same chat must not revive a callback from an older visit.
      await renderChat(CHAT_A)
      await act(async () => delayedOpen(true))
      expect([dialogs.mergeOpen, dialogs.rebaseOpen, dialogs.prOpen, dialogs.squashOpen]).toEqual([false, false, false, false])
    }
  )

  it("does not submit a dialog from a previous chat after navigation", async () => {
    await renderChat(CHAT_A)
    await act(async () => dialogs.setRebaseOpen(true))
    const confirmOldDialog = dialogs.handleRebase
    await renderChat(CHAT_B)
    await act(async () => confirmOldDialog())
    expect(mocks.git.mock.calls.filter(([request]) => request.action === "rebase")).toEqual([])
  })

  it.each(["merge", "rebase"] as const)("opens a sidebar %s for its source chat in the same update as navigation", async (type) => {
    await renderChat(CHAT_A)
    await act(async () => {
      dialogs.openDialogForChat(type, CHAT_B.id, "target")
      root.render(createElement(Probe, { chat: CHAT_B }))
    })
    expect(dialogs[`${type}Open`]).toBe(true)
    expect(dialogs.branchName).toBe(CHAT_B.branch)
    expect(dialogs.selectedBranch).toBe("target")
    await act(async () => type === "merge" ? dialogs.handleMerge() : dialogs.handleRebase())
    expect(mocks.git).toHaveBeenCalledWith(expect.objectContaining({
      action: type, chatId: CHAT_B.id, sandboxId: CHAT_B.sandboxId,
      currentBranch: CHAT_B.branch, targetBranch: "target",
    }))
  })

  it("ignores a previous dialog's branch response after another chat opens a dialog", async () => {
    const oldBranches = deferred<Response>()
    mocks.fetch.mockReturnValueOnce(oldBranches.promise)
    await renderChat(CHAT_A)
    await act(async () => dialogs.setRebaseOpen(true))
    await renderChat(CHAT_B)
    await act(async () => dialogs.setRebaseOpen(true))
    await act(async () => oldBranches.resolve(Response.json({ branches: [{ name: "old-target" }] })))
    expect(dialogs.remoteBranches).toEqual(["main", "target"])
    expect(dialogs.selectedBranch).toBe("main")
  })

  it("ignores a branch response from a closed dialog when reopening on the same chat", async () => {
    const oldBranches = deferred<Response>()
    mocks.fetch.mockReturnValueOnce(oldBranches.promise)
    await renderChat(CHAT_A)
    await act(async () => dialogs.setRebaseOpen(true))
    await act(async () => dialogs.setRebaseOpen(false))
    await act(async () => dialogs.setRebaseOpen(true))
    await act(async () => oldBranches.resolve(Response.json({ branches: [{ name: "old-target" }] })))
    expect(dialogs.remoteBranches).toEqual(["main", "target"])
    expect(dialogs.selectedBranch).toBe("main")
  })

  it("ignores a previous chat's squash comparison", async () => {
    const oldComparison = deferred<Response>()
    mocks.fetch.mockReturnValueOnce(oldComparison.promise)
    await renderChat(CHAT_A)
    await act(async () => dialogs.setSquashOpen(true))
    await renderChat(CHAT_B)
    await act(async () => oldComparison.resolve(Response.json({ ahead_by: 10 })))
    expect(dialogs.commitsAhead).toBe(0)
    expect(dialogs.squashOpen).toBe(false)
  })

  it("keeps a submitted action on its source chat without closing a later chat's dialog", async () => {
    const completion = deferred<{ ok: boolean; status: number; data: { conflict: boolean } }>()
    await renderChat(CHAT_A)
    await act(async () => dialogs.setRebaseOpen(true))
    mocks.git.mockReturnValueOnce(completion.promise)
    let action!: Promise<void>
    await act(async () => { action = dialogs.handleRebase() })
    await renderChat(CHAT_B)
    await act(async () => dialogs.setRebaseOpen(true))
    await act(async () => {
      completion.resolve({ ok: false, status: 409, data: { conflict: true } })
      await action
    })
    expect(mocks.git).toHaveBeenCalledWith(expect.objectContaining({ action: "rebase", chatId: CHAT_A.id }))
    expect(dialogs.rebaseOpen).toBe(true)
    expect(dialogs.rebaseConflict.inRebase).toBe(false)
  })
})

describe("pending git actions", () => {
  it.each(["merge", "rebase"] as const)("blocks another %s after leaving and returning to a chat", async (type) => {
    const completion = deferred<{ ok: boolean; status: number; data: object }>()
    await renderChat(CHAT_A)
    await act(async () => dialogs.openDialogForChat(type, CHAT_A.id))
    mocks.git.mockReturnValueOnce(completion.promise)
    let action!: Promise<void>
    await act(async () => { action = type === "merge" ? dialogs.handleMerge() : dialogs.handleRebase() })

    try {
      await renderChat(CHAT_B)
      expect(dialogs.actionLoading).toBe(false)
      await renderChat(CHAT_A)
      await act(async () => dialogs.openDialogForChat(type, CHAT_A.id))
      expect(dialogs.actionLoading).toBe(true)
      await act(async () => type === "merge" ? dialogs.handleMerge() : dialogs.handleRebase())
      expect(mocks.git.mock.calls.filter(([request]) => request.action === type)).toHaveLength(1)
    } finally {
      await act(async () => {
        completion.resolve({ ok: true, status: 200, data: {} })
        await action
      })
    }

    expect(dialogs.actionLoading).toBe(false)
    await act(async () => type === "merge" ? dialogs.handleMerge() : dialogs.handleRebase())
    expect(mocks.git.mock.calls.filter(([request]) => request.action === type)).toHaveLength(2)
  })

  it("blocks repeated submissions before the pending state renders", async () => {
    const completion = deferred<{ ok: boolean; status: number; data: object }>()
    await renderChat(CHAT_A)
    await act(async () => dialogs.setRebaseOpen(true))
    mocks.git.mockReturnValueOnce(completion.promise)
    let first!: Promise<void>
    let second!: Promise<void>
    await act(async () => {
      first = dialogs.handleRebase()
      second = dialogs.handleRebase()
    })
    try {
      expect(mocks.git.mock.calls.filter(([request]) => request.action === "rebase")).toHaveLength(1)
    } finally {
      await act(async () => {
        completion.resolve({ ok: true, status: 200, data: {} })
        await Promise.all([first, second])
      })
    }
  })

  it("tracks concurrent actions on different chats independently", async () => {
    const completionA = deferred<{ ok: boolean; status: number; data: object }>()
    const completionB = deferred<{ ok: boolean; status: number; data: object }>()
    await renderChat(CHAT_A)
    await act(async () => dialogs.setRebaseOpen(true))
    mocks.git.mockReturnValueOnce(completionA.promise)
    let actionA!: Promise<void>
    await act(async () => { actionA = dialogs.handleRebase() })
    await renderChat(CHAT_B)
    await act(async () => dialogs.setRebaseOpen(true))
    mocks.git.mockReturnValueOnce(completionB.promise)
    let actionB!: Promise<void>
    await act(async () => { actionB = dialogs.handleRebase() })

    try {
      await act(async () => {
        completionA.resolve({ ok: true, status: 200, data: {} })
        await actionA
      })
      expect(dialogs.actionLoading).toBe(true)
      await renderChat(CHAT_A)
      expect(dialogs.actionLoading).toBe(false)
      await renderChat(CHAT_B)
      expect(dialogs.actionLoading).toBe(true)
    } finally {
      await act(async () => {
        completionB.resolve({ ok: true, status: 200, data: {} })
        await actionB
      })
    }
    expect(dialogs.actionLoading).toBe(false)
  })
})

describe("git commands on a new chat", () => {
  const DRAFT: Chat = {
    ...makeChat("draft"), id: "draft-1", repo: "owner/repo", baseBranch: "feature-x",
    branch: null, sandboxId: null, displayName: null,
  }
  const CREATED: Chat = { ...DRAFT, id: "real", status: "creating" }
  const READY: Chat = { ...CREATED, branch: "agent/real", sandboxId: "sandbox-real", status: "ready" }
  const prepare = vi.fn<[draftId: string, onChatCreated: (chatId: string) => void], Promise<boolean>>()

  function DraftProbe({ chat }: { chat: Chat | null }) {
    dialogs = useGitDialogs({
      chat, chats: [READY, CHAT_B], updateChatById: vi.fn(),
      isDraftChatId: (id) => id === DRAFT.id, prepareDraftChat: prepare,
    })
    return null
  }
  const render = (chat: Chat | null) => act(async () => root.render(createElement(DraftProbe, { chat })))
  const openers = { merge: "setMergeOpen", rebase: "setRebaseOpen", pr: "setPROpen" } as const
  const submit = (type: keyof typeof openers) =>
    type === "merge" ? dialogs.handleMerge() : type === "rebase" ? dialogs.handleRebase() : dialogs.handleCreatePR()
  const sent = (type: keyof typeof openers) => type === "pr"
    ? mocks.fetch.mock.calls.filter(([url]) => url === "/api/github/pr").map(([, init]) => JSON.parse(init.body))
    : mocks.git.mock.calls.map(([request]) => request).filter((request) => request.action === type)

  beforeEach(() => {
    mocks.fetch.mockImplementation(async (url: string) => url === "/api/github/pr"
      ? Response.json({})
      : Response.json({ branches: [{ name: "main" }, { name: "feature-x" }] }))
  })

  // The selection can switch to the real chat before or after prepareDraftChat
  // reports its id, depending on when React renders the store update.
  it.each([
    ["merge", "selection first"], ["rebase", "selection first"], ["pr", "selection first"],
    ["rebase", "id first"],
  ] as const)("%s opens at once and runs on the chat's new branch once it is ready (%s)", async (type, order) => {
    const ready = deferred<boolean>()
    let onChatCreated!: (chatId: string) => void
    prepare.mockImplementation((_draftId, created) => { onChatCreated = created; return ready.promise })

    await render(DRAFT)
    await act(async () => dialogs[openers[type]](true))
    expect(dialogs[`${type}Open`]).toBe(true)
    expect(dialogs.sourceLabel).toBe("Untitled")
    expect(dialogs.selectedBranch).toBe("feature-x")
    await act(async () => dialogs.setSelectedBranch("main"))

    let action!: Promise<void>
    await act(async () => { action = submit(type) })
    expect(prepare).toHaveBeenCalledWith(DRAFT.id, expect.any(Function))

    if (order === "selection first") {
      await render(CREATED)
      await act(async () => onChatCreated(CREATED.id))
    } else {
      await act(async () => onChatCreated(CREATED.id))
      await render(CREATED)
    }
    expect(dialogs[`${type}Open`]).toBe(true)
    expect(dialogs.actionLoading).toBe(true)
    expect(sent(type)).toEqual([])

    await render(READY)
    await act(async () => {
      ready.resolve(true)
      await action
    })

    const expected = type === "pr"
      ? { head: READY.branch, base: "main", chatId: READY.id }
      : { chatId: READY.id, sandboxId: READY.sandboxId, currentBranch: READY.branch, targetBranch: "main" }
    expect(sent(type)).toEqual([expect.objectContaining(expected)])
    expect(dialogs[`${type}Open`]).toBe(false)
    expect(dialogs.actionLoading).toBe(false)
  })

  it("does not run the action after leaving the new chat while it is being prepared", async () => {
    const ready = deferred<boolean>()
    prepare.mockImplementation((_draftId, created) => { created(CREATED.id); return ready.promise })
    await render(DRAFT)
    await act(async () => dialogs.setRebaseOpen(true))
    let action!: Promise<void>
    await act(async () => { action = dialogs.handleRebase() })
    await render(CREATED)
    await render(CHAT_B)
    await act(async () => {
      ready.resolve(true)
      await action
    })
    await render(READY)

    expect(sent("rebase")).toEqual([])
    expect(dialogs.rebaseOpen).toBe(false)
    expect(dialogs.actionLoading).toBe(false)
  })

  it("closes the dialog without running the action when the chat can't be prepared", async () => {
    prepare.mockResolvedValue(false)
    await render(DRAFT)
    await act(async () => dialogs.setRebaseOpen(true))
    await act(async () => dialogs.handleRebase())

    expect(sent("rebase")).toEqual([])
    expect(dialogs.rebaseOpen).toBe(false)
    expect(dialogs.actionLoading).toBe(false)
  })
})
