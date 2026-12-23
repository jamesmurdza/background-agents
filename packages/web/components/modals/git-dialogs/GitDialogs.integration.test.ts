// @vitest-environment jsdom

import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { BaseDialogProps } from "@/components/modals/BaseDialog"
import type { Chat } from "@/lib/types"
import type { UseGitDialogsResult } from "./types"

const mocks = vi.hoisted(() => ({ git: vi.fn(), fetch: vi.fn() }))
vi.mock("./api", () => ({ callSandboxGit: mocks.git }))
vi.mock("@/lib/query/hooks/useSettingsQuery", () => ({
  useSettingsQuery: () => ({ data: { settings: { defaultPrDescriptionType: "short" } } }),
}))
// Keep the actual dialog controls and their hook; portal/focus behavior and
// decorative icons are unrelated to request completion and dialog ownership.
vi.mock("@/components/modals/BaseDialog", async () => {
  const { createElement } = await import("react")
  return {
    BaseDialog: ({ open, title, children }: BaseDialogProps) => open
      ? createElement("section", { role: "dialog", "aria-label": title }, children)
      : null,
  }
})
vi.mock("lucide-react", () => ({
  GitMerge: () => null, GitBranch: () => null, GitPullRequest: () => null,
  GitCommitVertical: () => null, ChevronDown: () => null, Loader2: () => null,
}))

import { MergeDialog } from "./MergeDialog"
import { RebaseDialog } from "./RebaseDialog"
import { PRDialog } from "./PRDialog"
import { SquashDialog } from "./SquashDialog"
import { useGitDialogs } from "./useGitDialogs"

const CHAT: Chat = {
  id: "chat", repo: "owner/repo", branch: "agent/chat", baseBranch: "main",
  sandboxId: "sandbox", sessionId: null, displayName: "Chat",
  messages: [], createdAt: 0, updatedAt: 0, status: "ready",
}
const DIALOGS = [
  { type: "merge", Component: MergeDialog, openField: "mergeOpen", setter: "setMergeOpen", label: "Merge" },
  { type: "rebase", Component: RebaseDialog, openField: "rebaseOpen", setter: "setRebaseOpen", label: "Rebase" },
  { type: "pr", Component: PRDialog, openField: "prOpen", setter: "setPROpen", label: "Create PR" },
  { type: "squash", Component: SquashDialog, openField: "squashOpen", setter: "setSquashOpen", label: "Squash" },
] as const
type DialogCase = typeof DIALOGS[number]
type DialogSubmission = { dialog: DialogCase; method: "button" | "enter" }

let root: Root
let container: HTMLDivElement
let dialogs: UseGitDialogsResult

function Probe({ dialog }: { dialog: DialogCase }) {
  const controls = useGitDialogs({ chat: CHAT, chats: [CHAT], updateChatById: vi.fn() })
  dialogs = controls
  return createElement(dialog.Component, {
    open: controls[dialog.openField], onClose: () => controls[dialog.setter](false),
    gitDialogs: controls, chat: CHAT,
  })
}

function button(label: string): HTMLButtonElement {
  const match = Array.from(container.querySelectorAll("button")).find((element) => element.textContent?.trim() === label)
  if (!match) throw new Error(`Missing button: ${label}`)
  return match
}

async function openDialog(dialog: DialogCase) {
  await act(async () => dialogs[dialog.setter](true))
  expect(container.querySelector('[role="dialog"]')).not.toBeNull()
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal("fetch", mocks.fetch)
  mocks.fetch.mockImplementation(async (url: string) => Response.json(
    url === "/api/github/compare" ? { ahead_by: 3 } : { branches: [{ name: "main" }] }
  ))
  mocks.git.mockResolvedValue({ ok: true, status: 200, data: {} })
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

describe("git dialog completion", () => {
  const submissions = DIALOGS.flatMap<DialogSubmission>((dialog) => dialog.type === "squash"
    ? [{ dialog, method: "button" }]
    : [{ dialog, method: "button" }, { dialog, method: "enter" }])

  it.each(submissions)("keeps a reopened $dialog.type dialog open after an earlier $method submission completes", async ({ dialog, method }) => {
    await act(async () => root.render(createElement(Probe, { dialog })))
    await openDialog(dialog)
    let complete!: () => void
    const completion = new Promise<void>((resolve) => { complete = resolve })
    if (dialog.type === "merge" || dialog.type === "rebase") {
      mocks.git.mockImplementationOnce(async () => {
        await completion
        return { ok: true, status: 200, data: {} }
      })
    } else {
      mocks.fetch.mockImplementationOnce(async () => {
        await completion
        return Response.json({})
      })
    }

    await act(async () => {
      if (method === "button") button(dialog.label).click()
      else {
        const input = container.querySelector("input")
        if (!input) throw new Error("Missing branch selector")
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      }
    })

    try {
      expect(dialogs.actionLoading).toBe(true)
      await act(async () => button("Cancel").click())
      expect(container.querySelector('[role="dialog"]')).toBeNull()
      await openDialog(dialog)
      expect(button(dialog.label).disabled).toBe(true)
    } finally {
      await act(async () => complete())
    }

    expect(dialogs[dialog.openField]).toBe(true)
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    expect(button(dialog.label).disabled).toBe(false)
  })

  it.each(DIALOGS)("closes the submitting $type dialog on completion", async (dialog) => {
    await act(async () => root.render(createElement(Probe, { dialog })))
    await openDialog(dialog)
    await act(async () => button(dialog.label).click())
    expect(dialogs[dialog.openField]).toBe(false)
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })
})
