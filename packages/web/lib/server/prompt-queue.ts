import { randomUUID } from "node:crypto"
import { expiredMaintenanceLease } from "./maintenance-lease"
import type { QueuedPrompt } from "@prisma/client"
import { prisma } from "@/lib/db/prisma"
import type { QueuedMessage } from "@/lib/types"

export type QueueItem = Pick<QueuedPrompt,
  "id" | "clientId" | "content" | "agent" | "model" | "reasoningEffort" | "uploadedFiles" | "lastError" | "position" | "userMessageId" | "status"
>

export function toQueuedMessage(item: QueueItem): QueuedMessage {
  return {
    id: item.id,
    clientId: item.clientId ?? undefined,
    userMessageId: item.userMessageId,
    status: item.status,
    content: item.content,
    agent: item.agent,
    model: item.model,
    reasoningEffort: item.reasoningEffort ?? undefined,
    uploadedFiles: (item.uploadedFiles as string[] | null) ?? undefined,
    lastError: item.lastError ?? undefined,
  }
}

export interface QueueInput {
  clientId: string
  content: string
  agent: string
  model: string
  reasoningEffort?: string
  /** Sandbox paths of attachments, already uploaded. */
  uploadedFiles?: string[]
}

export class QueueIdConflict extends Error {
  constructor() {
    super("A different prompt already uses this queue request ID")
  }
}

/**
 * One idempotent insert, with the FIFO position allocated by the chat row.
 * Queueing a prompt also resumes a paused queue, unless `resume` is false.
 */
export async function enqueuePrompt(chatId: string, input: QueueInput, { resume = true } = {}): Promise<QueuedPrompt> {
  return prisma.$transaction(async (tx) => {
    // Serialize inserts for this chat before checking clientId.
    // Otherwise two tabs can both observe no row and one gets a unique-key
    // failure instead of the same idempotent result.
    await tx.chat.update({ where: { id: chatId }, data: { queueSequence: { increment: 0 } } })
    const existing = await tx.queuedPrompt.findUnique({
      where: { chatId_clientId: { chatId, clientId: input.clientId } },
    })
    if (existing) {
      if (existing.status === "cancelled") return existing
      if (existing.content !== input.content || existing.agent !== input.agent || existing.model !== input.model || (existing.reasoningEffort ?? "default") !== (input.reasoningEffort ?? "default")) {
        throw new QueueIdConflict()
      }
      return existing
    }

    const chat = await tx.chat.update({
      where: { id: chatId },
      data: { queueSequence: { increment: 1 }, ...(resume && { queuePaused: false }) },
      select: { queueSequence: true },
    })
    return tx.queuedPrompt.create({
      data: {
        chatId,
        clientId: input.clientId,
        position: chat.queueSequence,
        content: input.content,
        agent: input.agent,
        model: input.model,
        reasoningEffort: input.reasoningEffort === "default" ? null : input.reasoningEffort,
        uploadedFiles: input.uploadedFiles,
        userMessageId: randomUUID(),
        assistantMessageId: randomUUID(),
      },
    })
  })
}

/** Remember removal even when a delayed POST has not reached the server yet. */
export async function cancelQueuedPrompt(
  chatId: string,
  identity: { clientId: string } | { id: string },
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    // Match the insert/claim lock order; a racing send sees the tombstone.
    await tx.chat.update({ where: { id: chatId }, data: { queueSequence: { increment: 0 } } })
    const existing = await tx.queuedPrompt.findFirst({ where: { chatId, ...identity } })
    if (existing) {
      if (existing.status === "cancelled") return true
      if (existing.status !== "queued") return false
      const removed = await tx.queuedPrompt.updateMany({
        where: { id: existing.id, chatId, status: "queued" }, data: { status: "cancelled" },
      })
      return removed.count === 1
    }
    if (!("clientId" in identity)) return false
    const chat = await tx.chat.update({
      where: { id: chatId }, data: { queueSequence: { increment: 1 } }, select: { queueSequence: true },
    })
    await tx.queuedPrompt.create({ data: {
      chatId, clientId: identity.clientId, position: chat.queueSequence, status: "cancelled",
      content: "", agent: "", model: "", userMessageId: randomUUID(), assistantMessageId: randomUUID(),
    } })
    return true
  })
}

class ClaimLost extends Error {}

/** Atomically reserve a ready chat and its oldest prompt for one worker. */
export async function claimNextPrompt(chatId: string): Promise<QueuedPrompt | null> {
  try {
    return await prisma.$transaction(async (tx) => {
      const next = await tx.queuedPrompt.findFirst({
        where: { chatId, status: "queued" },
        orderBy: { position: "asc" },
      })
      if (!next) return null

      const claimedChat = await tx.chat.updateMany({
        where: {
          id: chatId,
          status: "ready",
          backgroundSessionId: null,
          queuePaused: false,
          queueDispatchId: null,
          scheduledJobRun: null,
        },
        data: { status: "creating", queueDispatchId: next.id },
      })
      if (claimedChat.count !== 1) throw new ClaimLost()

      const claimedPrompt = await tx.queuedPrompt.updateMany({
        where: { id: next.id, status: "queued" },
        data: { status: "dispatching", claimedAt: new Date(), lastError: null },
      })
      if (claimedPrompt.count !== 1) throw new ClaimLost()
      return { ...next, status: "dispatching" }
    })
  } catch (error) {
    if (error instanceof ClaimLost) return null
    throw error
  }
}

/** A failed start remains queued and visible; manual resume avoids a hot retry loop. */
export async function releaseFailedPrompt(promptId: string, error: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const prompt = await tx.queuedPrompt.findUnique({ where: { id: promptId } })
    if (!prompt || prompt.status !== "dispatching") return
    await tx.queuedPrompt.update({
      where: { id: promptId },
      data: { status: "queued", claimedAt: null, lastError: error.slice(0, 1000) },
    })
    await tx.chat.updateMany({
      where: { id: prompt.chatId, queueDispatchId: promptId },
      data: { status: "ready", queuePaused: true, queueDispatchId: null },
    })
  })
}

/** Reconcile a worker that died before persisting a turn. */
export async function recoverStaleClaims(before: Date): Promise<number> {
  const stale = await prisma.queuedPrompt.findMany({
    where: { status: "dispatching", claimedAt: { lt: before } },
    select: { id: true, chatId: true, userMessageId: true },
  })
  let recovered = 0
  for (const prompt of stale) {
    await prisma.$transaction(async (tx) => {
      const existingMessage = await tx.message.findUnique({
        where: { id: prompt.userMessageId }, select: { id: true },
      })
      const updated = await tx.queuedPrompt.updateMany({
        where: { id: prompt.id, status: "dispatching", claimedAt: { lt: before } },
        data: existingMessage
          ? { status: "started", claimedAt: null }
          : { status: "queued", claimedAt: null, lastError: "Queue worker interrupted before the turn started" },
      })
      if (updated.count !== 1) return
      if (!existingMessage) {
        await tx.chat.updateMany({
          where: { id: prompt.chatId, status: { in: ["creating", "ready", "error"] }, backgroundSessionId: null, queueDispatchId: prompt.id },
          data: { status: "ready", queuePaused: true, queueDispatchId: null },
        })
      }
      recovered++
    })
  }
  // Cleanup requests are capped at three minutes and replacement requests at
  // five. They do not have QueuedPrompt rows, so recover their leases directly.
  const reservations = await prisma.chat.updateMany({
    where: {
      OR: [expiredMaintenanceLease("cleanup", before), expiredMaintenanceLease("replace", before)],
      status: { in: ["pending", "ready", "error"] },
      backgroundSessionId: null, activeAssistantMessageId: null,
    },
    data: { queueDispatchId: null },
  })
  const expiredCreation = {
    sandboxCreationClaimId: { not: null }, sandboxCreationClaimedAt: { lt: before },
    backgroundSessionId: null, activeAssistantMessageId: null,
  }
  // A direct-send worker can die after claiming creating but before persisting
  // an execution. Release its expired allocation lease and unblock that chat.
  const creators = await prisma.chat.updateMany({ where: { ...expiredCreation, status: "creating" },
    data: { sandboxCreationClaimId: null, sandboxCreationClaimedAt: null, status: "ready" } })
  const idleCreators = await prisma.chat.updateMany({ where: { ...expiredCreation, status: { in: ["pending", "ready", "error"] } },
    data: { sandboxCreationClaimId: null, sandboxCreationClaimedAt: null } })
  return recovered + reservations.count + creators.count + idleCreators.count
}
