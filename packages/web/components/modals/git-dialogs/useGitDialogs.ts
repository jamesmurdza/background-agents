"use client"

import { useState, useEffect, useCallback, useRef } from "react"
import { PATHS } from "@/lib/constants"
import { EMPTY_CONFLICT_STATE } from "@background-agents/common"
import type { Chat } from "@/lib/types"
import type { GitDialogType, UseGitDialogsOptions, UseGitDialogsResult, PRDescriptionType, RebaseConflictState } from "./types"
import { callSandboxGit } from "./api"

// ============================================================================
// useGitDialogs Hook
// ============================================================================

/** A merge/rebase/PR submitted on a new chat, waiting for that chat to be ready. */
interface DraftCommand {
  type: "merge" | "rebase" | "pr"
  draftId: string
  /** The real chat's id, once the draft has been turned into one. */
  chatId: string | null
  /** True once the real chat has a sandbox and its branch is on GitHub. */
  ready: boolean
  targetBranch: string
  squash: boolean
  descriptionType: PRDescriptionType
}

export function useGitDialogs({
  chat,
  chats,
  updateChatById,
  refetchMessages,
  setOnConflictStateChange,
  isDraftChatId,
  prepareDraftChat,
}: UseGitDialogsOptions): UseGitDialogsResult {
  const chatId = chat?.id ?? ""
  const branchName = chat?.branch ?? ""
  const baseBranch = chat?.baseBranch ?? ""
  const sandboxId = chat?.sandboxId ?? ""
  const repo = chat?.repo ?? ""
  const isDraft = Boolean(chatId && isDraftChatId?.(chatId))

  // A new visit gets a new identity even when navigating A -> B -> A. Old
  // callbacks must never open a dialog or submit an action on a later visit.
  const selectionRef = useRef({ chatId })
  if (selectionRef.current.chatId !== chatId) selectionRef.current = { chatId }
  const selection = selectionRef.current
  const isCurrentSelection = useCallback(() => selectionRef.current === selection, [selection])

  // Helpers to look up another chat on the same repo by branch. We use this
  // both for friendly display names ("merged into <chatname>" rather than the
  // branch name) and to coordinate post-merge updates with whichever other
  // chat owns the target branch.
  const findChatOnBranch = useCallback(
    (branch: string): Chat | null => {
      if (!chat) return null
      return chats.find((c) => c.repo === chat.repo && c.branch === branch) ?? null
    },
    [chat, chats]
  )
  const findOtherChatOnBranch = useCallback(
    (branch: string): Chat | null => {
      if (!chat) return null
      return (
        chats.find(
          (c) => c.id !== chat.id && c.repo === chat.repo && c.branch === branch
        ) ?? null
      )
    },
    [chat, chats]
  )
  const resolveChatName = useCallback(
    (branch: string): string | null => findChatOnBranch(branch)?.displayName ?? null,
    [findChatOnBranch]
  )

  // Parse owner/repo from repo string
  const [repoOwner, repoApiName] = repo.includes("/") ? repo.split("/") : ["", ""]

  // The source chat is part of the dialog state, not inferred from whichever
  // chat happens to be selected when an asynchronous callback finishes.
  const [dialog, setDialog] = useState<{ type: GitDialogType; chatId: string } | null>(null)
  const dialogRef = useRef(dialog)
  dialogRef.current = dialog

  // A merge/rebase/PR submitted on a new chat waits here while the draft
  // becomes a real chat (see prepareDraftChat). Creating the chat changes the
  // selected chat id, so its dialog follows the draft into the chat it became
  // instead of being treated as left behind by navigation.
  const [draftCommand, setDraftCommandState] = useState<DraftCommand | null>(null)
  const draftCommandRef = useRef(draftCommand)
  const setDraftCommand = useCallback((update: (current: DraftCommand | null) => DraftCommand | null) => {
    draftCommandRef.current = update(draftCommandRef.current)
    setDraftCommandState(draftCommandRef.current)
  }, [])
  const followsDraftCommand = draftCommand !== null && dialog?.chatId === draftCommand.draftId &&
    (draftCommand.chatId === null || draftCommand.chatId === chatId)
  const ownsDialog = dialog?.chatId === chatId || followsDraftCommand
  const mergeOpen = ownsDialog && dialog?.type === "merge"
  const rebaseOpen = ownsDialog && dialog?.type === "rebase"
  const prOpen = ownsDialog && dialog?.type === "pr"
  const squashOpen = ownsDialog && dialog?.type === "squash"
  const setDialogOpen = useCallback((type: GitDialogType, open: boolean) => {
    if (!isCurrentSelection()) return
    setDialog((current) => open ? { type, chatId } : current?.type === type ? null : current)
  }, [chatId, isCurrentSelection])
  const setMergeOpen = useCallback((open: boolean) => setDialogOpen("merge", open), [setDialogOpen])
  const setRebaseOpen = useCallback((open: boolean) => setDialogOpen("rebase", open), [setDialogOpen])
  const setPROpen = useCallback((open: boolean) => setDialogOpen("pr", open), [setDialogOpen])
  const setSquashOpen = useCallback((open: boolean) => setDialogOpen("squash", open), [setDialogOpen])

  // Shared state for branch picker
  const [remoteBranches, setRemoteBranches] = useState<string[]>([])
  const [selectedBranch, setSelectedBranchState] = useState("")
  const [branchesLoading, setBranchesLoading] = useState(false)
  const [pendingActions, setPendingActions] = useState<ReadonlyMap<string, symbol>>(() => new Map())
  // Claim synchronously as well as updating rendered state, so repeated
  // submissions cannot race React's next render. Claims survive navigation.
  const pendingActionsRef = useRef(pendingActions)
  const preparingDraftCommand = draftCommand !== null &&
    (followsDraftCommand || draftCommand.draftId === chatId || draftCommand.chatId === chatId)
  const actionLoading = pendingActions.has(chatId) || preparingDraftCommand

  // Track pre-selected branch from drag-and-drop. This ref is set when
  // setSelectedBranch is called before the dialog opens, and consumed
  // when fetchBranches runs.
  const pendingSelectedBranchRef = useRef<{ chatId: string; branch: string } | null>(null)
  const setSelectedBranch = useCallback((branch: string) => {
    if (!isCurrentSelection()) return
    // If a dialog is already open, just set the state directly
    if (mergeOpen || rebaseOpen || prOpen) {
      setSelectedBranchState(branch)
    } else {
      // Store in ref to be consumed when the dialog opens and branches are fetched
      pendingSelectedBranchRef.current = { chatId, branch }
      setSelectedBranchState(branch)
    }
  }, [chatId, mergeOpen, rebaseOpen, prOpen, isCurrentSelection])

  // Sidebar commands select their source chat and record the dialog intent
  // synchronously, so they need no delayed callback holding the old chat.
  const openDialogForChat = useCallback((type: GitDialogType, sourceChatId: string, branch = "") => {
    if (!isCurrentSelection()) return
    pendingSelectedBranchRef.current = { chatId: sourceChatId, branch }
    setDialog({ type, chatId: sourceChatId })
  }, [isCurrentSelection])

  // Merge-specific state
  const [squashMerge, setSquashMerge] = useState(false)

  // Squash-specific state
  const [commitsAhead, setCommitsAhead] = useState(0)
  const [commitsLoading, setCommitsLoading] = useState(false)

  // Conflict state
  const [rebaseConflict, setRebaseConflictState] = useState<RebaseConflictState>(EMPTY_CONFLICT_STATE)
  const setRebaseConflict = useCallback((state: RebaseConflictState) => {
    if (isCurrentSelection()) setRebaseConflictState(state)
  }, [isCurrentSelection])

  useEffect(() => {
    // The draft becoming a real chat is not navigation: keep its dialog state.
    const command = draftCommandRef.current
    if (command && dialogRef.current?.chatId === command.draftId &&
      (command.chatId === null || command.chatId === chatId)) return
    setDialog((current) => current?.chatId === chatId ? current : null)
    setRemoteBranches([])
    setSelectedBranchState("")
    setBranchesLoading(false)
    setCommitsAhead(0)
    setCommitsLoading(false)
    setSquashMerge(false)
    setRebaseConflictState(EMPTY_CONFLICT_STATE)
    if (pendingSelectedBranchRef.current?.chatId !== chatId) pendingSelectedBranchRef.current = null
  }, [chatId])

  // Subscribe to SSE conflict-state updates so the warning icon refreshes live
  // after the agent resolves a rebase conflict server-side.
  useEffect(() => {
    if (!setOnConflictStateChange) return
    setOnConflictStateChange((state) => setRebaseConflict(state))
    return () => setOnConflictStateChange(null)
  }, [setOnConflictStateChange, setRebaseConflict])

  // Always use "project" as the directory name - sandbox/create always uses this
  const repoName = "project"

  // Fetch branches when dialog opens
  const fetchBranches = useCallback(async () => {
    const isCurrentRequest = () => isCurrentSelection() && dialogRef.current === dialog
    if (!repoOwner || !repoApiName) {
      setRemoteBranches([])
      setSelectedBranchState("")
      return
    }

    setBranchesLoading(true)
    try {
      const res = await fetch(
        `/api/github/branches?owner=${encodeURIComponent(repoOwner)}&repo=${encodeURIComponent(repoApiName)}`
      )
      const data = await res.json()
      if (!isCurrentRequest()) return
      const branches = (data.branches || [])
        .map((b: { name: string }) => b.name)
        .filter((name: string) => name !== branchName)
      setRemoteBranches(branches)
      // Use pending branch from drag-and-drop if valid, otherwise fall back to baseBranch
      const pendingBranch = pendingSelectedBranchRef.current?.branch
      pendingSelectedBranchRef.current = null // Consume the pending value
      const defaultBranch = pendingBranch && branches.includes(pendingBranch)
        ? pendingBranch
        : branches.includes(baseBranch)
          ? baseBranch
          : branches[0] || ""
      setSelectedBranchState(defaultBranch)
    } catch (error) {
      if (!isCurrentRequest()) return
      // A branch-list failure should leave the dialog available for retry.
      console.error("[git-dialogs] Failed to fetch branches:", error)
      setRemoteBranches([])
    } finally {
      if (isCurrentRequest()) setBranchesLoading(false)
    }
  }, [repoOwner, repoApiName, branchName, baseBranch, dialog, isCurrentSelection])

  // Fetch branches when dialogs open
  useEffect(() => {
    if (mergeOpen || rebaseOpen || prOpen) {
      setSquashMerge(false)
      // Set selectedBranch to baseBranch immediately so user can submit while loading
      if (!pendingSelectedBranchRef.current && baseBranch) {
        setSelectedBranchState(baseBranch)
      }
      fetchBranches()
    }
  }, [mergeOpen, rebaseOpen, prOpen, fetchBranches, baseBranch])

  // Run a git action with the shared bookkeeping every handler needs: flip the
  // action-loading flag, swallow errors (the backend creates the user-facing
  // message), then — win or lose — refetch messages to surface that message and
  // optionally close the originating dialog. The action body only has to do the
  // work that's actually specific to it (fire the request, update local state).
  const runGitAction = useCallback(
    async (
      action: () => Promise<void>,
      closeDialog?: (open: boolean) => void
    ) => {
      if (!isCurrentSelection() || pendingActionsRef.current.has(chatId)) return
      const actionRequest = Symbol()
      const actionDialog = dialogRef.current
      const pending = new Map(pendingActionsRef.current)
      pending.set(chatId, actionRequest)
      pendingActionsRef.current = pending
      setPendingActions(pending)
      try {
        await action()
      } catch (error) {
        // The backend may create a message; refetch it while keeping the dialog usable.
        console.error("[git-dialogs] Git action failed:", error)
      } finally {
        try {
          if (chatId) await refetchMessages?.(chatId)
        } finally {
          if (pendingActionsRef.current.get(chatId) === actionRequest) {
            const remaining = new Map(pendingActionsRef.current)
            remaining.delete(chatId)
            pendingActionsRef.current = remaining
            setPendingActions(remaining)
            if (isCurrentSelection() && dialogRef.current === actionDialog) closeDialog?.(false)
          }
        }
      }
    },
    [chatId, refetchMessages, isCurrentSelection]
  )

  // callSandboxGit recreates an expired sandbox transparently and retries, but
  // the fresh sandboxId has to be persisted on the chat or the *next* action
  // would just hit the same dead id again.
  const syncRecreatedSandboxId = useCallback(
    (recreatedSandboxId: string | undefined) => {
      if (recreatedSandboxId && chat && recreatedSandboxId !== chat.sandboxId) {
        void updateChatById(chat.id, { sandboxId: recreatedSandboxId })
      }
    },
    [chat, updateChatById]
  )

  // Shared merge mechanics, parameterized so a merge submitted on a new chat
  // can run once that chat is ready, with the choices made in the dialog.
  const performMerge = useCallback(async (selectedBranch: string, squashMerge: boolean) => {
    if (!selectedBranch || !branchName || !sandboxId || !chatId) return

    // Look up the *other* chat that owns the target branch in this repo (if any).
    // We use it both pre-merge (to block merging into a running chat) and
    // post-merge (to pull changes into its sandbox / mark it needs-sync).
    const targetChat = findOtherChatOnBranch(selectedBranch)

    // Block merge into a running branch (frontend check only - backend creates the message)
    if (targetChat?.status === "running") {
      // The API will create the error message
      setMergeOpen(false)
      return
    }

    // Resolve names for the success message
    const sourceName = chat?.displayName || branchName
    const targetName = resolveChatName(selectedBranch) || selectedBranch

    await runGitAction(async () => {
      const { ok, status, data, recreatedSandboxId } = await callSandboxGit<{
        conflict?: boolean
        inMerge?: boolean
        conflictedFiles?: string[]
        needsSync?: boolean
      }>({
        sandboxId,
        repoPath: `${PATHS.SANDBOX_HOME}/${repoName}`,
        action: "merge",
        targetBranch: selectedBranch,
        currentBranch: branchName,
        squash: squashMerge,
        repoOwner,
        repoApiName,
        targetSandboxId: targetChat?.sandboxId ?? null,
        chatId,
        sourceName,
        targetName,
      })

      syncRecreatedSandboxId(recreatedSandboxId)

      if (status === 409 && data.conflict && data.inMerge) {
        setRebaseConflict({
          inRebase: false,
          inMerge: true,
          conflictedFiles: data.conflictedFiles || [],
        })
        return
      }

      if (!ok) return

      // If sandbox was stopped, mark the target chat's branch as needing sync
      // so it pulls the merged changes on next wake.
      if (data.needsSync && targetChat) {
        void updateChatById(targetChat.id, { needsSync: true })
      }

      // If this chat has no parent chat, advance its base branch to the merge
      // target so subsequent rebases/squashes use the right reference.
      if (!chat?.parentChatId) {
        void updateChatById(chatId, { baseBranch: selectedBranch })
      }
    }, setMergeOpen)
  }, [branchName, sandboxId, chatId, repoName, repoOwner, repoApiName, findOtherChatOnBranch, chat, resolveChatName, updateChatById, runGitAction, syncRecreatedSandboxId, setMergeOpen])

  // Shared rebase mechanics, parameterized on the target branch so callers
  // that already know it (the rebase-suggestion banner) can skip the
  // dialog's own selectedBranch state entirely.
  const performRebase = useCallback(async (targetBranch: string, closeDialog?: (open: boolean) => void) => {
    if (!targetBranch || !branchName || !sandboxId || !chatId) return

    await runGitAction(async () => {
      const { ok, status, data, recreatedSandboxId } = await callSandboxGit<{
        conflict?: boolean
        conflictedFiles?: string[]
      }>({
        sandboxId,
        repoPath: `${PATHS.SANDBOX_HOME}/${repoName}`,
        action: "rebase",
        targetBranch,
        currentBranch: branchName,
        repoOwner,
        repoApiName,
        chatId,
      })

      syncRecreatedSandboxId(recreatedSandboxId)

      if (status === 409 && data.conflict) {
        setRebaseConflict({
          inRebase: true,
          inMerge: false,
          conflictedFiles: data.conflictedFiles || [],
        })
        return
      }

      if (!ok) return
    }, closeDialog)
  }, [branchName, sandboxId, chatId, repoName, repoOwner, repoApiName, runGitAction, syncRecreatedSandboxId])

  // Rebase onto an explicit branch, bypassing the dialog entirely.
  const rebaseOnto = useCallback(async (targetBranch: string) => {
    await performRebase(targetBranch)
  }, [performRebase])

  // Shared PR creation, parameterized like performMerge.
  const performCreatePR = useCallback(async (selectedBranch: string, descriptionType: PRDescriptionType) => {
    if (!selectedBranch || !branchName || !repoOwner || !repoApiName || !chatId) return

    await runGitAction(async () => {
      await fetch("/api/github/pr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner: repoOwner,
          repo: repoApiName,
          head: branchName,
          base: selectedBranch,
          descriptionType,
          chatId,
        }),
      })
    }, setPROpen)
  }, [branchName, repoOwner, repoApiName, chatId, runGitAction, setPROpen])

  // Submitting on a new chat: make it the same chat you'd have after sending a
  // first message (real chat, sandbox, new branch pushed), then run the action
  // there. The dialog stays open and loading until the action finishes.
  const submitDraftCommand = useCallback(async (command: Pick<DraftCommand, "type" | "targetBranch" | "squash" | "descriptionType">) => {
    if (!command.targetBranch || !prepareDraftChat || !isCurrentSelection() || draftCommandRef.current) return
    const draftId = chatId
    const created: { chatId: string | null } = { chatId: null }
    setDraftCommand(() => ({ ...command, draftId, chatId: null, ready: false }))
    let ready = false
    try {
      ready = await prepareDraftChat(draftId, (realId) => {
        created.chatId = realId
        setDraftCommand((current) => current?.draftId === draftId ? { ...current, chatId: realId } : current)
      })
    } catch (error) {
      // prepareDraftChat reports its own failures to the user; just give up.
      console.error("[git-dialogs] Failed to prepare new chat for git action:", error)
    }
    if (ready && created.chatId) {
      setDraftCommand((current) => current?.draftId === draftId ? { ...current, ready: true } : current)
      return
    }
    setDraftCommand((current) => current?.draftId === draftId ? null : current)
    setDialog((current) => current && (current.chatId === draftId || current.chatId === created.chatId) ? null : current)
  }, [chatId, prepareDraftChat, isCurrentSelection, setDraftCommand])

  // Move a draft command's dialog onto the real chat, then run the action once
  // the chat's sandbox and branch are in place.
  useEffect(() => {
    const command = draftCommand
    // Still on the draft: the selection hasn't switched to the real chat yet.
    if (!command || command.chatId === null || chatId === command.draftId) return
    const current = dialogRef.current
    const dialogOpen = current?.type === command.type &&
      (current.chatId === command.draftId || current.chatId === command.chatId)
    // Navigated away from the new chat, or closed the dialog: don't run it.
    if (command.chatId !== chatId || !dialogOpen) {
      setDraftCommand((pending) => pending === command ? null : pending)
      if (current?.chatId === command.draftId) setDialog(null)
      return
    }
    if (current.chatId === command.draftId) {
      // Keep the dialog's target pick when its branch list reloads for the real chat.
      pendingSelectedBranchRef.current = { chatId, branch: command.targetBranch }
      setDialog({ type: command.type, chatId })
      return
    }
    if (!command.ready || !sandboxId || !branchName) return
    setDraftCommand((pending) => pending === command ? null : pending)
    if (command.type === "rebase") void performRebase(command.targetBranch, setRebaseOpen)
    else if (command.type === "merge") void performMerge(command.targetBranch, command.squash)
    else void performCreatePR(command.targetBranch, command.descriptionType)
  }, [draftCommand, dialog, chatId, sandboxId, branchName, setDraftCommand, performRebase, performMerge, performCreatePR, setRebaseOpen])

  const handleMerge = useCallback(async () => {
    if (isDraft) {
      await submitDraftCommand({ type: "merge", targetBranch: selectedBranch, squash: squashMerge, descriptionType: "short" })
      return
    }
    await performMerge(selectedBranch, squashMerge)
  }, [isDraft, submitDraftCommand, performMerge, selectedBranch, squashMerge])

  const handleCreatePR = useCallback(async (descriptionType: PRDescriptionType = "short") => {
    if (isDraft) {
      await submitDraftCommand({ type: "pr", targetBranch: selectedBranch, squash: false, descriptionType })
      return
    }
    await performCreatePR(selectedBranch, descriptionType)
  }, [isDraft, submitDraftCommand, performCreatePR, selectedBranch])

  // Handle rebase from the dialog, using its own selected target branch.
  const handleRebase = useCallback(async () => {
    if (isDraft) {
      await submitDraftCommand({ type: "rebase", targetBranch: selectedBranch, squash: false, descriptionType: "short" })
      return
    }
    await performRebase(selectedBranch, setRebaseOpen)
  }, [isDraft, submitDraftCommand, performRebase, selectedBranch, setRebaseOpen])

  // Handle force push (temp-branch dance: push commits to a throwaway remote
  // branch so GitHub has the objects, then PATCH the real branch ref to that SHA).
  const handleForcePush = useCallback(async () => {
    if (!branchName || !sandboxId || !repoOwner || !repoApiName || !chatId) return

    await runGitAction(async () => {
      const { recreatedSandboxId } = await callSandboxGit({
        sandboxId,
        repoPath: `${PATHS.SANDBOX_HOME}/${repoName}`,
        action: "force-push",
        currentBranch: branchName,
        repoOwner,
        repoApiName,
        chatId,
      })
      syncRecreatedSandboxId(recreatedSandboxId)
    })
  }, [branchName, sandboxId, chatId, repoName, repoOwner, repoApiName, runGitAction, syncRecreatedSandboxId])

  // Handle abort conflict
  const handleAbortConflict = useCallback(async () => {
    if (!sandboxId || !chatId) return
    const isMerge = rebaseConflict.inMerge

    await runGitAction(async () => {
      const { ok, recreatedSandboxId } = await callSandboxGit({
        sandboxId,
        repoPath: `${PATHS.SANDBOX_HOME}/${repoName}`,
        action: isMerge ? "abort-merge" : "abort-rebase",
        chatId,
      })

      syncRecreatedSandboxId(recreatedSandboxId)

      // A recreated sandbox has no rebase/merge in progress (fresh clone) —
      // either way there's nothing left to abort, so treat it as resolved.
      if (ok || recreatedSandboxId) setRebaseConflict(EMPTY_CONFLICT_STATE)
    })
  }, [sandboxId, chatId, repoName, rebaseConflict.inMerge, runGitAction, syncRecreatedSandboxId])

  // Fetch commits ahead when squash dialog opens
  const fetchCommitsAhead = useCallback(async () => {
    const isCurrentRequest = () => isCurrentSelection() && dialogRef.current === dialog
    if (!repoOwner || !repoApiName || !baseBranch || !branchName) {
      setCommitsAhead(0)
      return
    }
    setCommitsLoading(true)
    try {
      const res = await fetch("/api/github/compare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner: repoOwner,
          repo: repoApiName,
          base: baseBranch,
          head: branchName,
        }),
      })
      const data = await res.json()
      if (!isCurrentRequest()) return
      if (res.ok && typeof data.ahead_by === "number") {
        setCommitsAhead(data.ahead_by)
      } else {
        setCommitsAhead(0)
      }
    } catch (error) {
      if (!isCurrentRequest()) return
      // Keep squash disabled when the comparison cannot be loaded.
      console.error("[git-dialogs] Failed to compare branches:", error)
      setCommitsAhead(0)
    } finally {
      if (isCurrentRequest()) setCommitsLoading(false)
    }
  }, [repoOwner, repoApiName, baseBranch, branchName, dialog, isCurrentSelection])

  // Fetch commits ahead when squash dialog opens
  useEffect(() => {
    if (squashOpen) {
      fetchCommitsAhead()
    }
  }, [squashOpen, fetchCommitsAhead])

  // Handle squash
  const handleSquash = useCallback(async () => {
    if (!branchName || !sandboxId || !chatId || commitsAhead < 2) return

    await runGitAction(async () => {
      await fetch("/api/github/squash", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner: repoOwner,
          repo: repoApiName,
          head: branchName,
          base: baseBranch,
          sandboxId,
          chatId,
        }),
      })
    }, setSquashOpen)
  }, [branchName, sandboxId, chatId, commitsAhead, baseBranch, repoOwner, repoApiName, runGitAction])

  // Check rebase status
  const checkRebaseStatus = useCallback(async () => {
    if (!sandboxId) return

    try {
      const { ok, data } = await callSandboxGit<{
        inRebase?: boolean
        inMerge?: boolean
        conflictedFiles?: string[]
      }>({
        sandboxId,
        repoPath: `${PATHS.SANDBOX_HOME}/${repoName}`,
        action: "check-rebase-status",
      })

      if (ok) {
        setRebaseConflict({
          inRebase: data.inRebase || false,
          inMerge: data.inMerge || false,
          conflictedFiles: data.conflictedFiles || [],
        })
      }
    } catch (error) {
      // Conflict checks are best-effort; a failed check must not block git actions.
      console.error("[git-dialogs] Failed to check conflict status:", error)
    }
  }, [sandboxId, repoName, setRebaseConflict])

  // Check status on mount/sandbox change
  useEffect(() => {
    if (sandboxId) {
      checkRebaseStatus()
    }
  }, [sandboxId, checkRebaseStatus])

  return {
    openDialogForChat,
    mergeOpen,
    setMergeOpen,
    rebaseOpen,
    setRebaseOpen,
    prOpen,
    setPROpen,
    squashOpen,
    setSquashOpen,
    remoteBranches,
    selectedBranch,
    setSelectedBranch,
    branchesLoading,
    actionLoading,
    squashMerge,
    setSquashMerge,
    commitsAhead,
    commitsLoading,
    baseBranch,
    branchName,
    sourceLabel: branchName
      ? resolveChatName(branchName) || branchName
      : isDraft || draftCommand !== null ? "Untitled" : "No chat",
    branchLabel: (branch: string) => resolveChatName(branch) || branch,
    handleMerge,
    handleRebase,
    rebaseOnto,
    handleCreatePR,
    handleSquash,
    handleForcePush,
    handleAbortConflict,
    rebaseConflict,
    setRebaseConflict,
    checkRebaseStatus,
  }
}
