"use client"

import { useState, useEffect, useCallback, useMemo } from "react"
import { ChevronLeft } from "lucide-react"
import { usePathname } from "next/navigation"
import { useSession } from "next-auth/react"
import { useQueryClient } from "@tanstack/react-query"
import { MobileHeader } from "@/components/MobileHeader"
import { Sidebar } from "@/components/Sidebar"
import { ChatPanel } from "@/components/ChatPanel"
import { PreviewView } from "@/components/PreviewView"
import { AppModals } from "@/components/AppModals"
import { useGitDialogs } from "@/components/modals/git-dialogs"
import type { SlashCommandType } from "@/components/SlashCommandMenu"
import { PaletteProvider, usePalette } from "@/components/search-palette"
import { basename } from "@/lib/format"
import { useChatWithSync } from "@/lib/hooks/useChatWithSync"
import { useMobile } from "@/lib/hooks/useMobile"
import { useGitHubTokenCheck } from "@/lib/hooks/useGitHubTokenCheck"
import { usePreview } from "@/lib/hooks/usePreview"
import { usePageTitle } from "@/lib/hooks/usePageTitle"
import { useUrlSync } from "@/lib/hooks/useUrlSync"
import { useSandboxActions } from "@/lib/hooks/useSandboxActions"
import { useDraftChat } from "@/lib/hooks/useDraftChat"
import { usePendingMessageReplay } from "@/lib/hooks/usePendingMessageReplay"
import { usePaletteProps } from "@/lib/hooks/usePaletteProps"
import { useSendMessage } from "@/lib/hooks/useSendMessage"
import { useTopUpSettle } from "@/lib/hooks/useTopUpSettle"
import { useBranching } from "@/lib/hooks/useBranching"
import { useChatNavigation } from "@/lib/hooks/useChatNavigation"
import { useRepoSelectHandler } from "@/lib/hooks/useRepoSelectHandler"
import { materializeDraftWithPending, ensureSandboxForChat } from "@/lib/sandbox-client"
import { LocalSyncManager } from "@/lib/hooks/useLocalSync"
import { getElectronAPI } from "@/lib/hooks/useElectron"
import { useToastStore } from "@/lib/stores/toast-store"
import { NAVIGATE_TO_CHAT_EVENT, type NavigateToChatEventDetail } from "@/lib/notify"
import {
  ChatProvider,
  ModalProvider,
  useModals,
  GitProvider,
  SidebarProvider,
  useSidebar,
  type ChatContextValue,
  type GitContextValue,
} from "@/lib/contexts"
import { NEW_REPOSITORY, getFreeModelForAgent, type Message } from "@/lib/types"
import { useReposQuery, useBranchesQuery, useServersQuery } from "@/lib/query"
import type { GitHubRepo, GitHubBranch } from "@/lib/github"
import { hasPendingMessage } from "@/lib/pending-message"

function ChatPanelWithPalette(props: React.ComponentProps<typeof ChatPanel>) {
  const { openCommand } = usePalette()
  return <ChatPanel {...props} onOpenCommandPalette={openCommand} />
}

function MobileHeaderWithPalette(props: React.ComponentProps<typeof MobileHeader>) {
  const { openCommand } = usePalette()
  return <MobileHeader {...props} onOpenCommandPalette={openCommand} />
}

// =============================================================================
// HomePage - Wrapper that sets up providers
// =============================================================================
export default function HomePage() {
  const isMobile = useMobile()

  return (
    <SidebarProvider>
      <HomePageWithSidebar isMobile={isMobile} />
    </SidebarProvider>
  )
}

// Inner component that can access sidebar context to pass closeMobileSidebar to ModalProvider
function HomePageWithSidebar({ isMobile }: { isMobile: boolean }) {
  const sidebar = useSidebar()

  return (
    <ModalProvider
      isMobile={isMobile}
      onMobileSidebarClose={sidebar.closeMobileSidebar}
    >
      <HomePageContent isMobile={isMobile} />
    </ModalProvider>
  )
}

// =============================================================================
// HomePageContent - Main content inside providers, can use useModals() and useSidebar()
// =============================================================================
interface HomePageContentProps {
  isMobile: boolean
}

function HomePageContent({ isMobile }: HomePageContentProps) {
  const pathname = usePathname()
  const { data: session } = useSession()
  const { githubTokenInvalid, dismissReAuthBanner } = useGitHubTokenCheck()
  const modals = useModals()
  const sidebar = useSidebar()
  const queryClient = useQueryClient()

  // Derived route state for page title (uses Next.js pathname for SSR compatibility)
  const isNewChatRoute = pathname === "/chat/new"

  const {
    chats,
    currentChat,
    currentChatId,
    settings,
    credentialFlags,
    isHydrated,
    isLoading,
    isLoadingMessages,
    deletingChatIds,
    unseenChatIds,
    startNewChat,
    selectChat,
    removeChat,
    setChatArchived,
    setChatPinned,
    renameChat,
    updateChatRepo,
    updateCurrentChat,
    sendMessage,
    stopAgent,
    updateSettings,
    addMessage,
    enqueueMessage,
    removeQueuedMessage,
    resumeQueue,
    updateChatById,
    refetchMessages,
    reloadChat,
    drafts,
    updateDraft,
    clearDraft,
    draftChatConfig,
    isDraftChatId,
    updateDraftChatConfig,
    materializeDraft,
    setOnConflictStateChange,
    limitReachedState,
    setLimitReachedState,
    dismissLimitReached,
    retryWithOpenCode,
  } = useChatWithSync()


  // Additional state not in contexts
  const [skillsModalOpen, setSkillsModalOpen] = useState(false)

  // Sandbox/repo actions (env vars, download, open in VS Code/GitHub, git clipboard)
  const {
    isDownloading,
    githubBranchUrl,
    envVarsChatEnvVars,
    envVarsRepoEnvVars,
    envVarsDeployEnvVars,
    handleOpenEnvVars,
    handleSaveEnvVars,
    handleDownloadProject,
    handleOpenInGitHub,
    handleCopyCloneCommand,
    handleCopyCheckoutCommand,
    handleOpenInVSCode,
  } = useSandboxActions({
    currentChat,
    currentChatId,
    chats,
    isDraftChatId,
    onOpenEnvVarsModal: () => modals.setEnvVarsModalOpen(true),
    draftChatConfig,
    updateDraftChatConfig,
  })

  // Use TanStack Query for server polling
  const serversQuery = useServersQuery(
    currentChat?.sandboxId,
    currentChat?.previewUrlPattern
  )
  const availableServers = serversQuery.data ?? []

  // Preview state from hook — also handles auto-opening the first new server
  // that appears in the current sandbox.
  const preview = usePreview({
    currentChat,
    updateCurrentChat,
    availableServers,
  })

  // Use TanStack Query for repos and branches
  const reposQuery = useReposQuery()
  const repos = reposQuery.data ?? []

  // Parse current repo for branches query
  const [currentOwner, currentRepoName] = (currentChat?.repo ?? "").split("/")
  const branchesQuery = useBranchesQuery(
    currentChat?.repo !== NEW_REPOSITORY ? currentOwner : "",
    currentChat?.repo !== NEW_REPOSITORY ? currentRepoName : ""
  )
  const branches = branchesQuery.data ?? []

  // Handler for adding messages to current chat
  const handleAddMessage = useCallback((message: Message) => {
    if (currentChatId) {
      addMessage(currentChatId, message)
    }
  }, [currentChatId, addMessage])

  // Close mobile sidebar when switching to desktop
  useEffect(() => {
    if (!isMobile) {
      sidebar.setMobileSidebarOpen(false)
    }
  }, [isMobile, sidebar])

  // Set once on landing back from a successful Stripe checkout; see below.
  const [settlingTopUp, setSettlingTopUp] = useState(false)
  useTopUpSettle(settlingTopUp)

  // Stripe's Checkout success/cancel URLs redirect back to "/" with a `topup`
  // query param. Surface it as a toast, jump to the Credits tab on success so
  // the user lands where the (webhook-credited, so not instant) balance shows
  // up, then scrub the param so a refresh doesn't re-trigger it.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const topup = params.get("topup")
    if (!topup) return

    if (topup === "success") {
      useToastStore.getState().addToast({
        title: "Payment received",
        body: "Your credits will show up in a few seconds.",
      })
      modals.openSettingsSection("credits")
      // The webhook credits the balance out of band from this redirect, so the
      // settings query this page just mounted with predates the payment. Poll
      // it briefly (see useTopUpSettle) rather than leaving a red dot over
      // credits the user has already bought.
      setSettlingTopUp(true)
    } else if (topup === "cancelled") {
      useToastStore.getState().addToast({ title: "Checkout cancelled" })
    }

    params.delete("topup")
    params.delete("session_id")
    const query = params.toString()
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`)
    // Meant to run once, right after landing back from Stripe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Auto-select first chat on mobile when no chat is selected
  useEffect(() => {
    if (isMobile && isHydrated && !currentChatId && chats.length > 0) {
      // Sort by last activity and select the most recent
      const sortedChats = [...chats].sort((a, b) =>
        (b.lastActiveAt ?? b.createdAt) - (a.lastActiveAt ?? a.createdAt)
      )
      const firstChat = sortedChats[0]
      if (firstChat) {
        selectChat(firstChat.id)
      }
    }
  }, [isMobile, isHydrated, currentChatId, chats, selectChat])


  // Auto-enter draft mode if user is authenticated but has no chat selected.
  // This replaces the old auto-create behavior - now we just enter draft mode
  // which doesn't create a database record until the first message is sent.
  // Skip when there is a pending message in sessionStorage — the replay effect
  // below will handle chat creation when sending the pending message.
  useEffect(() => {
    if (!isHydrated || currentChatId || !session) return
    if (hasPendingMessage()) return
    // Enter draft mode instead of creating a real chat
    startNewChat()
  }, [isHydrated, currentChatId, session, startNewChat])

  // =============================================================================
  // URL Sync (for initial load and browser back/forward only)
  // =============================================================================
  // Handled by useUrlSync: it syncs URL → state on initial hydrated render and
  // on popstate. Interactive handlers (handleSelectChat, etc.) update state
  // directly and use pushState; they don't go through this hook.
  useUrlSync({
    isHydrated,
    currentChatId,
    isDraftChatId,
    selectChat,
    startNewChat,
    startAgentDraft: (agent) =>
      startNewChat(NEW_REPOSITORY, "main", undefined, true, "pending", agent),
    setActiveView: sidebar.setActiveView,
  })

  // =============================================================================
  // Draft Chat & Display Chat
  // =============================================================================
  // For users without a real chat (either unauthenticated or authenticated with
  // a draft chat ID), useDraftChat synthesizes a "draft" chat so the UI is
  // interactive. It also owns the draft-input state, the agent/model routing
  // for unauth/auth drafts, and the optimistic-message bookkeeping shown the
  // instant a draft is sent.
  const {
    displayCurrentChat,
    isDraftMode,
    handleUpdateChatProp,
    currentDraft,
    handleDraftChange,
    setOptimisticDraft,
  } = useDraftChat({
    isHydrated,
    currentChat,
    currentChatId,
    settings,
    credentialFlags,
    draftChatConfig,
    isDraftChatId,
    updateDraftChatConfig,
    updateCurrentChat,
    materializeDraft,
    drafts,
    updateDraft,
  })

  // Git dialogs state — the hook does its own target-chat lookups internally
  // (finding the chat that owns a branch in this repo) given `chats` and
  // `updateChatById`, and subscribes to SSE conflict updates via
  // setOnConflictStateChange so the warning icon refreshes live. Backend
  // creates messages directly in DB; refetchMessages pulls them down. Uses
  // displayCurrentChat (not the real currentChat) so draft chats — which have
  // no DB row yet but do have repo/baseBranch data — still populate the
  // branch dropdowns correctly.
  const gitDialogs = useGitDialogs({
    chat: displayCurrentChat ?? null,
    chats,
    updateChatById,
    refetchMessages,
    setOnConflictStateChange,
  })

  // Chat/job navigation: view-switching handlers, keyboard traversal,
  // merge/rebase requests, and the URL-reconciliation effects (draft promotion,
  // stale-chat redirect).
  const {
    handleNewChat,
    handleSelectChat,
    handleRepoFilterChange,
    handleNavigateChat,
    handleRequestMergeChats,
    handleRequestRebaseChat,
    getNextChatId,
  } = useChatNavigation({
    isHydrated,
    isLoading,
    session,
    modals,
    sidebar,
    chats,
    currentChatId,
    displayCurrentChat,
    repos,
    isDraftChatId,
    selectChat,
    startNewChat,
    gitDialogs,
  })

  // Clicking a "finished"/"push" notification (an in-app toast, or a native OS
  // notification relayed from Electron's main process) should bring that chat
  // into view. Both paths funnel through the same window event so there's one
  // place that decides what "navigate to chat" means (select it, switch out of
  // the scheduled-jobs view, update the URL). Scrolling to the relevant message
  // once there is handled separately in useChatComposer, since that's the only
  // place that owns the message-list scroll position.
  useEffect(() => {
    const handleNavigate = (chatId: string) => {
      if (chatId) handleSelectChat(chatId)
    }
    const handleWindowEvent = (event: Event) => {
      const chatId = (event as CustomEvent<NavigateToChatEventDetail>).detail?.chatId
      if (chatId) handleNavigate(chatId)
    }
    window.addEventListener(NAVIGATE_TO_CHAT_EVENT, handleWindowEvent)

    const api = getElectronAPI()
    const cleanupElectron = api?.onNavigateToChat(handleNavigate)

    return () => {
      window.removeEventListener(NAVIGATE_TO_CHAT_EVENT, handleWindowEvent)
      cleanupElectron?.()
    }
  }, [handleSelectChat])

  // Repo selection for the current chat (+ the transient setup-remote error toast).
  const { errorBanner, handleRepoSelect } = useRepoSelectHandler({
    displayCurrentChat,
    isDraftMode,
    updateDraftChatConfig,
    updateChatRepo,
  })

  // Dynamic page title based on current view
  const pageTitle = useMemo(() => {
    if (displayCurrentChat?.displayName) {
      return displayCurrentChat.displayName
    }
    if (isNewChatRoute || isDraftMode) {
      return "New Chat"
    }
    return null
  }, [isNewChatRoute, isDraftMode, displayCurrentChat?.displayName])

  usePageTitle(pageTitle)

  // "User clicked send" flow — owns handleSendMessage and the isSendingMessage
  // flag (with its auto-reset effects).
  const { handleSendMessage, isSendingMessage } = useSendMessage({
    sidebar,
    displayCurrentChat,
    currentChatId,
    isDraftMode,
    sendMessage,
    setOptimisticDraft,
    openSignInModal: modals.setSignInModalOpen,
  })

  // =============================================================================
  // Handlers
  // =============================================================================

  // Handler for the Create Repository palette/slash command.
  const handleCreateRepo = () => {
    if (!session) {
      modals.setSignInModalOpen(true)
      return
    }
    modals.setRepoCreateOpen(true)
  }

  // After sign-in, replay any pending message saved before the OAuth redirect.
  // The hook handles the two-effect coordination (create chat → stage send →
  // send once the chat appears in `chats`) and the once-per-session guard.
  usePendingMessageReplay({
    isHydrated,
    chats,
    currentChatId,
    startNewChat,
    sendMessage,
    updateChatById,
    onReplayBegin: () => modals.setSignInModalOpen(false),
  })

  // "Branch this chat" family — owns canBranch + the three branch handlers
  // (bare / with-message / from-queue). All flow through one shared helper.
  const {
    canBranch,
    handleBranchChat,
    handleBranchFromChat,
    handleBranchWithMessage,
    handleBranchQueuedMessage,
  } = useBranching({
    currentChat,
    chats,
    startNewChat,
    sendMessage,
    removeQueuedMessage,
    openSignInModal: modals.setSignInModalOpen,
  })

  // /merge, /rebase, /pr are offered as soon as a repo+branch is selected
  // (see useChatComposer.ts's hasBranch), even on a draft chat with no
  // sandbox yet — selecting a repo shouldn't itself cost a sandbox boot.
  // Invoking one of these commands is the actual point of intent, so that's
  // when we lazily materialize the draft and ensure its sandbox/working
  // branch exist, then open the dialog as usual. (/squash isn't offered
  // until a real working branch with commits exists — see hasWorkingBranch
  // — so this is always a no-op passthrough for it; kept here anyway so
  // every git-dialog command goes through the same guard.)
  const ensureChatReadyForGitCommand = useCallback(async (): Promise<boolean> => {
    if (!isDraftMode || !displayCurrentChat) return true
    const draftId = displayCurrentChat.id
    const chatId = await materializeDraftWithPending(draftId, materializeDraft, draftChatConfig, updateDraftChatConfig)
    if (!chatId) {
      useToastStore.getState().addToast({ title: "Couldn't prepare this chat — try again." })
      return false
    }
    const ensured = await ensureSandboxForChat(chatId, queryClient)
    if (!ensured) {
      useToastStore.getState().addToast({ title: "Couldn't prepare this chat — try again." })
      return false
    }
    return true
  }, [isDraftMode, displayCurrentChat, materializeDraft, draftChatConfig, updateDraftChatConfig, queryClient])

  const handleSlashCommand = useCallback((command: SlashCommandType) => {
    switch (command) {
      case "merge":
        void ensureChatReadyForGitCommand().then((ready) => ready && gitDialogs.setMergeOpen(true))
        break
      case "rebase":
        void ensureChatReadyForGitCommand().then((ready) => ready && gitDialogs.setRebaseOpen(true))
        break
      case "pr":
        void ensureChatReadyForGitCommand().then((ready) => ready && gitDialogs.setPROpen(true))
        break
      case "squash":
        void ensureChatReadyForGitCommand().then((ready) => ready && gitDialogs.setSquashOpen(true))
        break
      case "branch":
        handleBranchChat()
        break
      case "abort":
        // Same confirmation dialog as the conflict banner's "abort" link —
        // discarding conflict-resolution progress is destructive.
        modals.setAbortConflictOpen(true)
        break
    }
  }, [gitDialogs, handleBranchChat, modals, ensureChatReadyForGitCommand])

  // Palette handlers
  const handlePaletteSelectRepo = useCallback((repo: GitHubRepo) => {
    // Create new chat with the repo - branch selection happens via the header button
    startNewChat(`${repo.owner.login}/${repo.name}`, repo.default_branch)
  }, [startNewChat])

  const handlePaletteSelectBranch = useCallback((repo: GitHubRepo, branch: GitHubBranch) => {
    // Create a new chat with this repo and branch
    startNewChat(`${repo.owner.login}/${repo.name}`, branch.name)
  }, [startNewChat])

  // Command palette handler (wraps handleSlashCommand to accept string)
  const handleRunCommand = useCallback((command: string) => {
    handleSlashCommand(command as SlashCommandType)
  }, [handleSlashCommand])

  // Don't render chats until hydrated to avoid SSR mismatch
  const displayChats = isHydrated ? chats : []
  const displayCurrentChatId = isHydrated ? currentChatId : null

  // Props shared by the desktop split-pane and mobile full-screen PreviewView.
  // Only style/className differ between the two layouts.
  const previewCommonProps = {
    item: preview.previewItem,
    sandboxId: currentChat?.sandboxId ?? null,
    chatId: currentChat?.id ?? null,
    onSandboxRecreated: (sandboxId: string, serverUrl?: { port: number; url: string }) => {
      // Preview URLs are scoped to the sandbox that generated them, so a
      // recreation always invalidates the open server item's url too —
      // without this patch the iframe/external-link would keep pointing at
      // the deleted sandbox even though sandboxId itself is now current.
      if (!serverUrl) {
        handleUpdateChatProp({ sandboxId })
        return
      }
      const previewItems = currentChat?.previewItems?.map((it) =>
        it.type === "server" && it.port === serverUrl.port ? { ...it, url: serverUrl.url } : it
      )
      handleUpdateChatProp({ sandboxId, previewItems })
    },
    repo: currentChat?.repo && currentChat.repo !== NEW_REPOSITORY ? currentChat.repo : null,
    branch: currentChat?.branch ?? currentChat?.baseBranch ?? null,
    onClose: preview.closePreview,
    allItems: preview.previewItems,
    onSelectItem: preview.selectPreviewItem,
    onCloseItem: preview.closePreviewItem,
    onOpenItem: preview.openPreview,
    messages: currentChat?.messages,
  }

  // Build context values for child components
  const chatContextValue: ChatContextValue = useMemo(() => ({
    currentChat: displayCurrentChat,
    currentChatId: displayCurrentChatId,
    chats: displayChats,
    settings,
    credentialFlags,
    isHydrated,
    isLoadingMessages,
    isSending: isSendingMessage,
    selectChat: handleSelectChat,
    startNewChat,
    removeChat,
    renameChat,
    updateCurrentChat: handleUpdateChatProp,
    updateChatById,
    sendMessage: handleSendMessage,
    stopAgent,
    addMessage: handleAddMessage,
    enqueueMessage,
    removeQueuedMessage,
    resumeQueue,
    drafts,
    updateDraft,
    clearDraft,
    isDraftChatId,
    draftChatConfig,
    updateDraftChatConfig,
    refetchMessages,
    deletingChatIds,
    unseenChatIds,
    updateChatRepo,
  }), [
    displayCurrentChat, displayCurrentChatId, displayChats, settings, credentialFlags,
    isHydrated, isLoadingMessages, isSendingMessage, handleSelectChat, startNewChat,
    removeChat, renameChat, handleUpdateChatProp, updateChatById, handleSendMessage,
    stopAgent, handleAddMessage, enqueueMessage, removeQueuedMessage, resumeQueue,
    drafts, updateDraft, clearDraft, isDraftChatId, draftChatConfig, updateDraftChatConfig,
    refetchMessages, deletingChatIds, unseenChatIds, updateChatRepo,
  ])

  const gitContextValue: GitContextValue = useMemo(() => ({
    ...gitDialogs,
    canBranch,
    handleBranchChat,
    handleBranchWithMessage,
    handleBranchQueuedMessage,
  }), [gitDialogs, canBranch, handleBranchChat, handleBranchWithMessage, handleBranchQueuedMessage])

  // Assemble the (large) PaletteProvider props object — see usePaletteProps
  // for the conditional-action wiring (terminal open/toggle, sign-in/out,
  // git-command gating, etc.).
  const paletteProps = usePaletteProps({
    isMobile,
    repos,
    branches,
    displayChats,
    displayCurrentChatId,
    currentChat,
    draftRepo: draftChatConfig?.id === currentChatId ? draftChatConfig.repo : null,
    availableServers,
    canBranch,
    githubBranchUrl,
    isDownloading,
    handleOpenInGitHub,
    handleOpenInVSCode,
    handleDownloadProject,
    handleCopyCloneCommand,
    handleCopyCheckoutCommand,
    handleOpenEnvVars,
    handleArchiveChat: (chatId) => setChatArchived(chatId, true, getNextChatId),
    handlePaletteSelectRepo,
    handlePaletteSelectBranch,
    handleRepoFilterChange,
    handleRunCommand,
    handleNewChat,
    handleBranchChat,
    handleCreateRepo,
    handleNavigateChat,
    handleSelectChat,
    modals,
    sidebar,
    preview,
    onToggleSkillsModal: () => setSkillsModalOpen((prev) => !prev),
    materializeDraft,
    draftChatConfig,
    updateDraftChatConfig,
    updateChatById,
  })

  return (
    <PaletteProvider {...paletteProps}>
    <ChatProvider value={chatContextValue}>
    <GitProvider value={gitContextValue}>
    <LocalSyncManager />
    <div className={`flex overflow-hidden ${isMobile ? 'h-screen-mobile' : 'h-screen'}`}>
      {/* Sidebar — desktop renders inline, mobile renders as a drawer.
          The Sidebar component branches on isMobile internally, so the only
          props that actually differ are the collapse/width controls (no-op on
          mobile), the drawer-specific mobileOpen/onMobileClose, and the
          scheduled-jobs handler (which also closes the drawer on mobile). */}
      <Sidebar
        chats={displayChats}
        currentChatId={displayCurrentChatId}
        deletingChatIds={deletingChatIds}
        unseenChatIds={unseenChatIds}
        onSelectChat={handleSelectChat}
        onNewChat={handleNewChat}
        onDeleteChat={(chatId) => {
          // Always confirm deletions triggered from the sidebar "..." menu.
          modals.setDeleteConfirmChatId(chatId)
        }}
        onPinChat={(chatId, pinned) => setChatPinned(chatId, pinned)}
        onBranchChat={handleBranchFromChat}
        onArchiveChat={(chatId) => setChatArchived(chatId, true, getNextChatId)}
        onUnarchiveChat={(chatId) => setChatArchived(chatId, false, getNextChatId)}
        onRenameChat={renameChat}
        isMobile={isMobile}
        collapsed={isMobile ? false : sidebar.collapsed}
        onToggleCollapse={isMobile ? () => {} : () => sidebar.toggleCollapse()}
        width={isMobile ? 280 : sidebar.width}
        onWidthChange={isMobile ? () => {} : sidebar.setWidth}
        mobileOpen={isMobile ? sidebar.mobileSidebarOpen : undefined}
        onMobileClose={isMobile ? () => sidebar.setMobileSidebarOpen(false) : undefined}
        repoFilter={sidebar.repoFilter}
        onRepoFilterChange={handleRepoFilterChange}
        chatVisibilityFilters={sidebar.chatVisibilityFilters}
        onToggleChatVisibilityFilter={sidebar.toggleChatVisibilityFilter}
        collapsedChatIds={sidebar.collapsedChatIds}
        onToggleChatCollapsed={sidebar.toggleChatCollapsed}
        onRequestMergeChats={handleRequestMergeChats}
        onRequestRebaseChat={handleRequestRebaseChat}
        isLoadingChats={!isHydrated || (isLoading && displayChats.length === 0)}
      />

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Mobile Header */}
        {isMobile && (
          <MobileHeaderWithPalette
            chat={displayCurrentChat}
            githubBranchUrl={githubBranchUrl}
            onOpenMenu={() => sidebar.setMobileSidebarOpen(true)}
            onOpenInGitHub={handleOpenInGitHub}
            onOpenEnvVars={handleOpenEnvVars}
            onOpenSkills={() => setSkillsModalOpen(true)}
            isAdmin={!!session?.user?.isAdmin}
            onOpenSandboxResize={
              currentChat?.sandboxId || (displayCurrentChatId && isDraftChatId(displayCurrentChatId)) ? () => modals.setSandboxResizeModalOpen(true) : undefined
            }
          />
        )}

        <div className="flex-1 flex min-h-0">
            <div className="flex-1 flex flex-col min-w-0">
              <ChatPanelWithPalette
                  chat={displayCurrentChat}
                  settings={settings}
                  credentialFlags={credentialFlags}
                  showCreditDialog={(provider, creditBalance) => {
                    // Keep any server-rejected message available for an explicit retry.
                    if (limitReachedState.show) return
                    setLimitReachedState({ show: true, provider, creditBalance })
                  }}
                  onSendMessage={handleSendMessage}
                  onReload={reloadChat}
                  onEnqueueMessage={enqueueMessage}
                  onRemoveQueuedMessage={removeQueuedMessage}
                  onResumeQueue={resumeQueue}
                  onStopAgent={stopAgent}
                  onUpdateChat={handleUpdateChatProp}
                  onSlashCommand={handleSlashCommand}
                  onOpenFile={(filePath) => {
                    const filename = basename(filePath)
                    preview.openPreview({ type: "file", filePath, filename })
                  }}
                  onOpenChanges={() => preview.openPreview({ type: "changes" })}
                  onOpenEnvVars={handleOpenEnvVars}
                  onOpenSkills={() => setSkillsModalOpen(true)}
                  isDraftChat={!!displayCurrentChatId && isDraftChatId(displayCurrentChatId)}
                  pendingMcpServers={draftChatConfig?.id === displayCurrentChatId ? draftChatConfig.pendingMcpServers : undefined}
                  onPendingMcpServersChange={(servers) => updateDraftChatConfig({ pendingMcpServers: servers })}
                  isMobile={isMobile}
                  isLoadingMessages={isLoadingMessages}
                  draft={currentDraft}
                  onDraftChange={handleDraftChange}
                  isSending={isSendingMessage}
                  isAuthenticated={!!session}
                  isAdmin={!!session?.user?.isAdmin}
                  onOpenSandboxResize={
                    currentChat?.sandboxId || (displayCurrentChatId && isDraftChatId(displayCurrentChatId)) ? () => modals.setSandboxResizeModalOpen(true) : undefined
                  }
                  onSelectChat={handleSelectChat}
              />
            </div>
            {!isMobile && preview.previewOpen && (
              <>
                <div
                  onMouseDown={preview.startPreviewResize}
                  className="group flex-shrink-0 w-1 cursor-col-resize relative"
                  aria-label="Resize preview"
                  role="separator"
                >
                  <span className="absolute inset-y-0 left-1/2 -translate-x-1/2 w-px bg-border/60 group-hover:bg-border group-active:bg-primary transition-colors" />
                </div>
                <PreviewView
                  style={{ width: preview.previewWidth }}
                  className="flex-shrink-0"
                  {...previewCommonProps}
                />
              </>
            )}
            {!preview.previewOpen && preview.previewItems.length > 0 && (
              <button
                onClick={preview.showPreview}
                className="fixed right-0 top-1/2 -translate-y-1/2 z-40 flex h-12 w-5 items-center justify-center rounded-l-md border border-r-0 border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
                title="Show preview"
                aria-label="Show preview panel"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
            )}
          </div>
      </div>

      {/* Mobile preview - full-screen overlay since there's no room for a split pane. */}
      {isMobile && preview.previewOpen && (
        <div className="fixed inset-0 z-50 flex flex-col bg-card pt-safe">
          <PreviewView
            className="flex-1 min-h-0"
            {...previewCommonProps}
          />
        </div>
      )}

      {/* Transparent full-screen shield during split drag so the cursor isn't
          swallowed by iframes or other child elements. */}
      {preview.isResizingPreview && (
        <div className="fixed inset-0 z-[999] cursor-col-resize" />
      )}

      {/* Transient error toast — auto-dismisses 5s after errorBanner is set. */}
      {errorBanner && (
        <div
          role="alert"
          className="fixed top-4 right-4 z-[1000] max-w-md bg-destructive text-destructive-foreground px-4 py-3 rounded-md shadow-lg text-sm animate-in fade-in slide-in-from-top-2 duration-200"
        >
          {errorBanner}
        </div>
      )}

      <AppModals
        isMobile={isMobile}
        githubTokenInvalid={githubTokenInvalid}
        onDismissReAuthBanner={dismissReAuthBanner}
        onRepoSelect={handleRepoSelect}
        onSaveSettings={updateSettings}
        onSaveEnvVars={handleSaveEnvVars}
        envVarsChatEnvVars={envVarsChatEnvVars}
        envVarsRepoEnvVars={envVarsRepoEnvVars}
        envVarsDeployEnvVars={envVarsDeployEnvVars}
        skillsModalOpen={skillsModalOpen}
        onSkillsModalOpenChange={setSkillsModalOpen}
        onSlashCommand={handleSlashCommand}
        onDeleteChat={(chatId) => removeChat(chatId, getNextChatId)}
        limitReachedState={limitReachedState}
        onDismissLimitReached={dismissLimitReached}
        onContinueWithOpenCode={() => {
          if (limitReachedState.pendingMessage) {
            retryWithOpenCode()
          } else {
            handleUpdateChatProp({ agent: "opencode", model: getFreeModelForAgent("opencode") })
            dismissLimitReached()
          }
        }}
      />
    </div>
    </GitProvider>
    </ChatProvider>
    </PaletteProvider>
  )
}
