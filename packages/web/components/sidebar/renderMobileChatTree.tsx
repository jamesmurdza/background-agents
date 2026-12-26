"use client"

import type React from "react"
import { isRealRepo, type Chat } from "@/lib/types"
import { flattenChatTree, getChatDisplayTitle } from "@/lib/chat-tree"
import { MobileChatItem } from "./MobileChatItem"

interface RenderMobileChatTreeArgs {
  roots: Chat[]
  childrenByParent: Map<string, Chat[]>
  collapsedChatIds: Set<string>
  currentChatId: string | null
  deletingChatIds: Set<string>
  unseenChatIds?: Set<string>
  onToggleCollapsed: (id: string) => void
  onSelectChat: (id: string) => void
  onDeleteChat: (id: string) => void
  /** When provided, rows render a "Pin"/"Unpin" action. */
  onPin?: (id: string, pinned: boolean) => void
  /** When provided, rows render a "Branch chat" action — on chats with a repo
   *  only, since branching clones one. */
  onBranch?: (id: string) => void
  /** When provided, rows render an "Archive" action (used by the active section). */
  onArchive?: (id: string) => void
  /** When provided, rows render an "Unarchive" action (used by the archived section). */
  onUnarchive?: (id: string) => void
  onRequestRename: (id: string, name: string) => void
}

/**
 * Mobile counterpart to renderChatTree: flattens the chat tree (roots +
 * childrenByParent) into a depth-first list of MobileChatItem rows via
 * {@link flattenChatTree}, so branched chats are indented and collapsible,
 * matching the desktop sidebar.
 */
export function renderMobileChatTree(args: RenderMobileChatTreeArgs): React.ReactNode[] {
  return flattenChatTree(args.roots, args.childrenByParent, args.collapsedChatIds, (chat, depth, children, isExpanded) => (
    <MobileChatItem
      key={chat.id}
      chat={chat}
      isActive={chat.id === args.currentChatId}
      isDeleting={args.deletingChatIds.has(chat.id)}
      isUnseen={args.unseenChatIds?.has(chat.id) ?? false}
      depth={depth}
      hasChildren={children.length > 0}
      isExpanded={isExpanded}
      onToggleExpanded={() => args.onToggleCollapsed(chat.id)}
      onSelect={() => args.onSelectChat(chat.id)}
      onDelete={() => args.onDeleteChat(chat.id)}
      onPin={args.onPin && !chat.archived ? (pinned) => args.onPin!(chat.id, pinned) : undefined}
      onBranch={args.onBranch && !chat.archived && isRealRepo(chat.repo) ? () => args.onBranch!(chat.id) : undefined}
      onArchive={args.onArchive && !chat.archived ? () => args.onArchive!(chat.id) : undefined}
      onUnarchive={args.onUnarchive && chat.archived ? () => args.onUnarchive!(chat.id) : undefined}
      onRequestRename={() => args.onRequestRename(chat.id, getChatDisplayTitle(chat))}
    />
  ))
}
