"use client"

/**
 * Controller for {@link ChatPanel}: owns the composer input, slash-command menu,
 * plan-mode toggle, file-upload state, scroll bookkeeping, and the send /
 * keyboard handlers + derived send-state flags. ChatPanel consumes this and is
 * left as a layout container that wires the returned state into its sub-views.
 */

import {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  useCallback,
} from "react"
import { useModals, useGit } from "@/lib/contexts"
import { useSettingsQuery } from "@/lib/query/hooks/useSettingsQuery" // FIX: needed to load custom endpoints
import type { Chat, Settings, CredentialFlags } from "@/lib/types"
import {
  isRealRepo,
  agentModels,
  hasCredentialsForModel,
  resolveAgent,
  resolveChatModel,
  agentSupportsPlanMode,
} from "@/lib/types"
import { filterSlashCommandsWithConflict, filterSingleCommand, CREATE_REPO_COMMAND } from "@background-agents/common"
import type { SlashCommandType } from "@/components/SlashCommandMenu"
import { useFileUpload } from "@/lib/hooks/useFileUpload"
import { isModKeyPressed } from "@/lib/keyboard"
import { useToastStore } from "@/lib/stores/toast-store"
import { useChatCommentsStore, withPendingComments } from "@/lib/stores/chat-comments-store"
import { NAVIGATE_TO_CHAT_EVENT, type NavigateToChatEventDetail } from "@/lib/notify"
import { hasActiveQueue } from "@/lib/chat-state"
import { queuedSendNotice } from "@/lib/composer-queue"
import { exhaustedCreditProvider } from "@/lib/credit-limit"
import { useReasoningEffortPreference } from "./useReasoningEffortPreference"

interface UseChatComposerArgs {
  chat: Chat | null
  settings: Settings
  credentialFlags: CredentialFlags
  draft: string
  onDraftChange?: (draft: string) => void
  isMobile: boolean
  isSending: boolean
  isAuthenticated: boolean
  showCreditDialog: (provider?: string, creditBalance?: number | null) => void
  onSendMessage: (message: string, agent: string, model: string, files?: File[], planMode?: boolean, reasoningEffort?: string) => void
  onEnqueueMessage?: (message: string, agent?: string, model?: string, reasoningEffort?: string, files?: File[]) => Promise<boolean>
  onResumeQueue?: () => void
  onUpdateChat?: (updates: Partial<Chat>) => void
  onSlashCommand?: (command: SlashCommandType) => void
}

export function useChatComposer({
  chat,
  settings,
  credentialFlags,
  draft,
  onDraftChange,
  isMobile,
  isSending,
  isAuthenticated,
  showCreditDialog,
  onSendMessage,
  onEnqueueMessage,
  onResumeQueue,
  onUpdateChat,
  onSlashCommand,
}: UseChatComposerArgs) {
  // Get modal and git state from contexts
  const modals = useModals()
  const git = useGit()
  // Use draft prop as input value (controlled component pattern for per-chat drafts)
  const input = draft
  const setInput = useCallback((value: string) => {
    onDraftChange?.(value)
  }, [onDraftChange])
  const [userHasScrolledUp, setUserHasScrolledUp] = useState(false)
  // Slash command menu state
  const [slashMenuOpen, setSlashMenuOpen] = useState(false)
  const [slashSelectedIndex, setSlashSelectedIndex] = useState(0)
  // Plan mode state - persisted to database via onUpdateChat, with local state for immediate UI updates
  const [planModeEnabled, setPlanModeEnabledLocal] = useState(chat?.planModeEnabled ?? false)
  // Sync local state when chat changes (switching between chats) or when chat.planModeEnabled changes
  useEffect(() => {
    setPlanModeEnabledLocal(chat?.planModeEnabled ?? false)
  }, [chat?.id, chat?.planModeEnabled])
  // Wrapper that updates both local state and persists to database
  const setPlanModeEnabled = useCallback((value: boolean | ((prev: boolean) => boolean)) => {
    // Calculate the new value outside the state setter to avoid calling onUpdateChat during render
    const newValue = typeof value === 'function' ? value(planModeEnabled) : value
    setPlanModeEnabledLocal(newValue)
    // Call onUpdateChat after the state update, not inside the setter callback
    onUpdateChat?.({ planModeEnabled: newValue })
  }, [onUpdateChat, planModeEnabled])
  // Current agent (from chat, the user's preference, or the default). Used for
  // the plan-mode check here and the model resolution below.
  const currentAgent = resolveAgent(chat?.agent, settings.defaultAgent)
  // Reset plan mode when switching to an agent that doesn't support it
  useEffect(() => {
    if (planModeEnabled && !agentSupportsPlanMode[currentAgent]) {
      setPlanModeEnabled(false)
    }
  }, [currentAgent, planModeEnabled, setPlanModeEnabled])
  // File upload state - using custom hook
  const fileUpload = useFileUpload({ onRequireSignIn: isAuthenticated ? undefined : () => modals.setSignInModalOpen(true) })
  const {
    pendingFiles,
    previewFile,
    fileContents,
    fileInputRef,
    removeFile,
    clearFiles,
    restoreFiles,
    setPreviewFile,
  } = fileUpload

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const messagesContainerRef = useRef<HTMLDivElement>(null)
  const prevChatIdRef = useRef<string | null>(null)

  const focusPrompt = useCallback((moveCursorToEnd: boolean = false) => {
    const textarea = textareaRef.current
    if (!textarea) return

    textarea.focus()

    if (moveCursorToEnd) {
      const end = textarea.value.length
      textarea.setSelectionRange(end, end)
    }
  }, [])

  // Resolve the model for the current agent (honoring the saved default).
  // Use the chat's stored model, but downgrade to a usable default when that model
  // is locked (no credentials, e.g. an existing Fable chat on a keyless account) or
  // no longer offered — so the chat keeps sending instead of stranding on a lock.
  // FIX: custom endpoints must be passed in. A chat pointed at one stores its model
  // as `endpoint:<id>`, which only appears in the model list when endpoints are
  // supplied. Without them the endpoint looks "no longer offered" and the chat
  // silently falls back to the agent's default (Claude Code's "Auto").
  const { data: settingsData } = useSettingsQuery()
  const customEndpoints = settingsData?.customEndpoints
  const currentModel = resolveChatModel(currentAgent, chat?.model, credentialFlags, settings.defaultModel, customEndpoints)
  const { reasoningEffort, setReasoningEffort, capability: reasoningEffortCapability } = useReasoningEffortPreference(currentAgent, currentModel)
  const balanceUsd = settingsData?.creditBalanceUsd ?? null
  const creditGate = { agent: currentAgent, credentialFlags, balanceUsd, providerMultipliers: settingsData?.providerMultipliers }
  const blockedProvider = exhaustedCreditProvider({ ...creditGate, model: currentModel })
  // Inspect the stored selection too: model resolution can fall back to a free
  // model as soon as the settings query reports an exhausted shared balance.
  const depletedProvider = exhaustedCreditProvider({ ...creditGate, model: chat?.model ?? currentModel })
  const notifiedOfDepletion = useRef(false)
  useEffect(() => {
    if (balanceUsd !== null && balanceUsd > 0 && !credentialFlags.SHARED_BALANCE_EXHAUSTED) {
      notifiedOfDepletion.current = false
    }
    if (depletedProvider && !notifiedOfDepletion.current) {
      notifiedOfDepletion.current = true
      showCreditDialog(depletedProvider, balanceUsd)
    }
  }, [depletedProvider, balanceUsd, credentialFlags.SHARED_BALANCE_EXHAUSTED, showCreditDialog])

  // Check if the selected model has required credentials
  const availableModels = agentModels[currentAgent] ?? []
  const selectedModelConfig = availableModels.find(m => m.value === currentModel)
  const hasRequiredCredentials = selectedModelConfig
    ? hasCredentialsForModel(selectedModelConfig, credentialFlags, currentAgent)
    : true

  // Conflict state (from context)
  const rebaseConflict = git.rebaseConflict
  const inConflict = !!(rebaseConflict?.inRebase || rebaseConflict?.inMerge)
  const isMergeConflict = rebaseConflict?.inMerge ?? false

  // Treat the chat as running while it has (non-paused) queued messages too,
  // so the UI doesn't flicker between ready and running as the queue drains.
  const hasQueued = (chat?.queuedMessages?.length ?? 0) > 0
  const needsRecovery = chat?.status === "error" || chat?.status === "disconnected"
  const isPaused = !!(chat?.queuePaused && hasQueued && chat.status !== "error")
  const isRunning = chat?.status === "running" || hasActiveQueue(chat)
  // Include isSending for instant feedback before server responds
  const isCreating = chat?.status === "creating" || isSending
  // Comments from the Changes panel and Select element go out with the next
  // message, ahead of what was typed.
  const pendingComments = useChatCommentsStore((state) => (chat ? state.byChat[chat.id] : undefined))
  const outgoing = withPendingComments(input, pendingComments ?? [])
  const clearSentInput = () => {
    setInput("")
    if (chat) useChatCommentsStore.getState().clearComments(chat.id)
  }
  const hasContent = !!outgoing || pendingFiles.length > 0
  const queueNotice = queuedSendNotice({ isRunning, isPaused, planMode: planModeEnabled, hasContent })
  // When the agent is running, messages are queued for later dispatch.
  const canQueue = !chat?.stopPending && !needsRecovery && !queueNotice && !!onEnqueueMessage && hasContent
  // Paused queue: always show the send button (either to enqueue a new prompt
  // at the end or to resume draining with nothing typed).
  // After a failed run, a new message is about that run ("continue"), so it is
  // sent first and the waiting prompts follow once it finishes. While
  // disconnected the run may still be going, so sending waits for a resync.
  const canSend = !chat?.stopPending && !queueNotice && !(chat?.status === "disconnected" && hasQueued) && (
    (hasContent && !isRunning && !isCreating && !isPaused) ||
    (isRunning && canQueue) ||
    isPaused)

  // Track if user has scrolled up from bottom
  const handleScroll = () => {
    const container = messagesContainerRef.current
    if (!container) return
    const isAtBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 100
    setUserHasScrolledUp(!isAtBottom)
  }

  // Auto-scroll to bottom when chat changes or content grows during streaming.
  // Includes queuedMessages so the pending-submission bubble (rendered before the
  // user's message lands in chat.messages) doesn't leave the view un-scrolled.
  useLayoutEffect(() => {
    const chatChanged = chat?.id !== prevChatIdRef.current
    prevChatIdRef.current = chat?.id ?? null

    if (chatChanged || !userHasScrolledUp) {
      const container = messagesContainerRef.current
      container?.scrollTo({ top: container.scrollHeight, behavior: "instant" })
    }
  }, [chat?.id, chat?.messages, chat?.queuedMessages, chat?.queuePaused, userHasScrolledUp])

  // Clicking a "finished"/"push" notification for the chat that's already open
  // should scroll down to reveal it, even if the user had scrolled up reading
  // history before it arrived (the effect above won't touch scroll position in
  // that case since chat.id hasn't changed). Navigating to a *different* chat
  // is handled by the chat-changed branch above once the chat prop updates.
  useEffect(() => {
    const handleWindowEvent = (event: Event) => {
      const chatId = (event as CustomEvent<NavigateToChatEventDetail>).detail?.chatId
      if (chatId && chatId === chat?.id) {
        setUserHasScrolledUp(false)
        messagesEndRef.current?.scrollIntoView({ behavior: "smooth" })
      }
    }
    window.addEventListener(NAVIGATE_TO_CHAT_EVENT, handleWindowEvent)
    return () => window.removeEventListener(NAVIGATE_TO_CHAT_EVENT, handleWindowEvent)
  }, [chat?.id])

  // Focus prompt when switching chats or when the welcome view transitions to
  // the messages view (which remounts the textarea in a different DOM location).
  useEffect(() => {
    if (isMobile) return
    const t = window.setTimeout(() => {
      focusPrompt(true)
    }, 0)
    return () => window.clearTimeout(t)
  }, [chat?.id, isCreating, isMobile, focusPrompt])

  // Auto-resize textarea - use requestAnimationFrame to batch DOM reads/writes
  // and avoid layout thrashing on every keystroke
  useEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return

    // Use rAF to batch DOM operations and avoid synchronous layout
    const rafId = requestAnimationFrame(() => {
      // Store current scroll position to avoid scroll jumps
      const scrollTop = textarea.scrollTop
      textarea.style.height = "auto"
      const maxHeight = isMobile ? 120 : 200
      textarea.style.height = Math.min(textarea.scrollHeight, maxHeight) + "px"
      textarea.scrollTop = scrollTop
    })

    return () => cancelAnimationFrame(rafId)
  }, [input, isMobile])

  // Update slash menu visibility based on input.
  const hasLinkedRepo = isRealRepo(chat?.repo)
  // /merge, /rebase, /pr only need a repo + a branch to act *against* — not
  // a sandbox/working branch that already exists. `baseBranch` is set as
  // soon as the user picks a repo and branch (even on a draft chat with no
  // sandbox yet); invoking one of those commands lazily materializes the
  // draft + sandbox at that point (see handleSlashCommand in app/page.tsx).
  const hasBranch = !!chat?.baseBranch || !!chat?.branch
  // /squash needs actual commits already on the working branch (it's a
  // no-op otherwise), so it stays hidden until a real working branch exists.
  const hasWorkingBranch = !!chat?.branch
  useEffect(() => {
    if (input.startsWith("/")) {
      setSlashMenuOpen(true)
    } else {
      setSlashMenuOpen(false)
      setSlashSelectedIndex(0)
    }
  }, [input])

  // Get filtered commands for keyboard navigation. When there's no linked repo,
  // the slash menu swaps in a single "Create repository" entry.
  const filteredCommands = useMemo(() => {
    if (hasLinkedRepo) return filterSlashCommandsWithConflict(input, inConflict, { hasBranch, hasWorkingBranch })
    return filterSingleCommand(input, CREATE_REPO_COMMAND)
  }, [input, hasLinkedRepo, inConflict, hasBranch, hasWorkingBranch])

  // Handle slash command selection
  const handleSlashCommandSelect = useCallback((command: SlashCommandType) => {
    setSlashMenuOpen(false)
    setSlashSelectedIndex(0)
    setInput("")
    if (command === "repo") {
      // Open the create repo modal directly
      modals.setRepoCreateOpen(true)
      return
    }
    if (command === "abort") {
      // Same confirmation dialog as the conflict banner's "abort" link —
      // discarding conflict-resolution progress is destructive.
      modals.setAbortConflictOpen(true)
      return
    }
    onSlashCommand?.(command)
  }, [onSlashCommand, modals, git, setInput])

  const enqueueInput = () => {
    if (!onEnqueueMessage) return
    const files = pendingFiles
    void onEnqueueMessage(outgoing, currentAgent, currentModel, reasoningEffort, files.length > 0 ? files.map(pf => pf.file) : undefined)
      .then((saved) => { if (!saved) restoreFiles(files) })
    clearSentInput()
    clearFiles()
  }

  const handleSend = () => {
    if (!canSend) return
    if (outgoing.length > 100_000) {
      useToastStore.getState().addToast({ title: "Message is too long", body: "Shorten your message to 100,000 characters or fewer. Your draft has been kept." })
      return
    }
    if (blockedProvider) {
      showCreditDialog(blockedProvider, balanceUsd)
      return
    }
    // A missing personal key still requires setup rather than a credit top-up.
    if (!hasRequiredCredentials) return

    // Reset scroll state so we snap to bottom when sending
    setUserHasScrolledUp(false)

    // If the agent is running, queue the message instead of sending.
    if (isRunning && onEnqueueMessage) {
      enqueueInput()
      textareaRef.current?.focus()
      return
    }

    // Paused queue: a new message goes to the end of the queue and unpauses it;
    // with nothing to send, just resume draining.
    if (isPaused) {
      if (hasContent && onEnqueueMessage) {
        enqueueInput()
      } else {
        onResumeQueue?.()
      }
      textareaRef.current?.focus()
      return
    }

    // Existing text-only chats use the same serialized server queue whether
    // they look ready or running in this browser. A direct send can otherwise
    // race the next prompt's wake-up before its own server claim is visible.
    // Keep first sends, attachments and plan mode on the direct path: it can
    // create the sandbox before uploading, and the queue doesn't carry plan mode.
    if (chat?.status === "ready" && !chat.id.startsWith("draft-") &&
        chat.messages.some((message) => !message.inherited) &&
        outgoing && pendingFiles.length === 0 && !planModeEnabled && onEnqueueMessage) {
      enqueueInput()
      textareaRef.current?.focus()
      return
    }

    // Pass files to sendMessage - upload will happen after sandbox is ready
    const files = pendingFiles.length > 0 ? pendingFiles.map(pf => pf.file) : undefined
    onSendMessage(outgoing, currentAgent, currentModel, files, planModeEnabled || undefined, reasoningEffort)
    clearSentInput()
    clearFiles()
    textareaRef.current?.focus()
  }

  // Branch-and-send: create a sibling chat off the current branch and dispatch
  // the message to it in the background. Triggered by Cmd/Alt/Ctrl+Enter or by
  // holding one of those modifiers while clicking the send button.
  const handleBranchSend = () => {
    if (git.canBranch && hasContent) {
      if (blockedProvider) {
        showCreditDialog(blockedProvider, balanceUsd)
        return
      }
      const files = pendingFiles.length > 0 ? pendingFiles.map(pf => pf.file) : undefined
      git.handleBranchWithMessage(outgoing, currentAgent, currentModel, reasoningEffort, files)
      clearSentInput()
      clearFiles()
      textareaRef.current?.focus()
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Handle slash command menu navigation
    if (slashMenuOpen && filteredCommands.length > 0 && onSlashCommand) {
      switch (e.key) {
        case "ArrowDown":
          e.preventDefault()
          setSlashSelectedIndex((prev) =>
            prev < filteredCommands.length - 1 ? prev + 1 : 0
          )
          return
        case "ArrowUp":
          e.preventDefault()
          setSlashSelectedIndex((prev) =>
            prev > 0 ? prev - 1 : filteredCommands.length - 1
          )
          return
        case "Enter":
          e.preventDefault()
          if (filteredCommands[slashSelectedIndex]) {
            handleSlashCommandSelect(filteredCommands[slashSelectedIndex].name as SlashCommandType)
          }
          return
        case "Tab":
          e.preventDefault()
          if (filteredCommands[slashSelectedIndex]) {
            handleSlashCommandSelect(filteredCommands[slashSelectedIndex].name as SlashCommandType)
          }
          return
        case "Escape":
          e.preventDefault()
          setSlashMenuOpen(false)
          setSlashSelectedIndex(0)
          setInput("")
          return
      }
    }

    // Shift+Enter to insert newline (let browser handle it)
    if (e.key === "Enter" && e.shiftKey) {
      return
    }

    // Option/Alt+Enter, Command/Meta+Enter, or Ctrl+Enter (non-macOS only) to branch and send
    if (e.key === "Enter" && (e.altKey || isModKeyPressed(e))) {
      e.preventDefault()
      handleBranchSend()
      return
    }

    // Normal enter to send
    if (e.key === "Enter") {
      e.preventDefault()
      handleSend()
    }
  }

  return {
    // contexts (re-exposed so the view doesn't re-read them)
    modals,
    git,
    // input + composer
    input,
    setInput,
    textareaRef,
    handleSend,
    handleBranchSend,
    canBranch: git.canBranch,
    handleKeyDown,
    // scroll
    messagesEndRef,
    messagesContainerRef,
    userHasScrolledUp,
    setUserHasScrolledUp,
    handleScroll,
    // slash menu
    slashMenuOpen,
    setSlashMenuOpen,
    slashSelectedIndex,
    setSlashSelectedIndex,
    filteredCommands,
    handleSlashCommandSelect,
    hasLinkedRepo,
    hasBranch,
    // plan mode
    planModeEnabled,
    setPlanModeEnabled,
    reasoningEffort,
    setReasoningEffort,
    reasoningEffortCapability,
    // agent/model
    currentAgent,
    currentModel,
    // conflict
    rebaseConflict,
    inConflict,
    isMergeConflict,
    // derived flags
    hasQueued,
    isPaused,
    isRunning,
    isCreating,
    canSend,
    canQueue,
    // file upload (pass-through)
    fileUpload,
    previewFile,
    fileContents,
    removeFile,
    setPreviewFile,
  }
}
