import { randomUUID } from "node:crypto"
import { Daytona } from "@daytonaio/sdk"
import { prisma } from "@/lib/db/prisma"
import { badRequest, internalError, isAuthError, notFound, requireAuth, serverConfigError } from "@/lib/db/api-helpers"
import { getSandboxOrExpired } from "@/lib/sandbox-lifecycle"
import { ensureSandboxStarted } from "@/lib/sandbox"
import { cleanSandboxCaches } from "@/lib/sandbox-cleanup"

export const maxDuration = 180

/** Explicit, owner-only cleanup. Never recreates a missing sandbox. */
export async function POST(req: Request, { params }: { params: Promise<{ chatId: string }> }) {
  const auth = await requireAuth()
  if (isAuthError(auth)) return auth
  const { chatId } = await params
  const body: unknown = await req.json().catch(() => null)
  if (!body || typeof body !== "object" || !("sandboxId" in body) || typeof body.sandboxId !== "string") {
    return badRequest("Missing sandboxId")
  }
  const chat = await prisma.chat.findUnique({ where: { id: chatId }, select: { userId: true, sandboxId: true } })
  if (!chat || chat.userId !== auth.userId) return notFound("Chat not found")
  if (!chat.sandboxId || chat.sandboxId !== body.sandboxId) return badRequest("The sandbox changed. Reload the chat.")
  const apiKey = process.env.DAYTONA_API_KEY
  if (!apiKey) return serverConfigError("DAYTONA_API_KEY")

  const claimId = `cleanup:${randomUUID()}`
  // Use the existing send/queue reservation without changing chat status.
  // An expired cleanup can be reclaimed explicitly if its worker was killed.
  const reserved = await prisma.chat.updateMany({
    where: {
      id: chatId, userId: auth.userId, sandboxId: chat.sandboxId,
      status: { in: ["pending", "ready", "error"] },
      backgroundSessionId: null, activeAssistantMessageId: null,
      OR: [
        { queueDispatchId: null },
        { queueDispatchId: { startsWith: "cleanup:" }, lastActiveAt: { lt: new Date(Date.now() - 4 * 60_000) } },
      ],
    },
    data: { queueDispatchId: claimId, queuePaused: true, lastActiveAt: new Date() },
  })
  if (reserved.count !== 1) return Response.json({ error: "The chat is busy. Stop the agent before freeing disk space." }, { status: 409 })
  try {
    const daytona = new Daytona({ apiKey, requestTimeoutMs: 15_000 })
    const sandbox = await getSandboxOrExpired(daytona, chat.sandboxId)
    if (sandbox instanceof Response) return sandbox
    // Cleanup must remain available even when capacity is too low to send.
    await ensureSandboxStarted(sandbox, 30, { installTools: false })
    return Response.json(await cleanSandboxCaches(sandbox))
  } catch (error) {
    console.error(`[sandbox-cleanup] Failed for chat ${chatId}:`, error instanceof Error ? error.name : "Unknown error")
    return internalError(error)
  } finally {
    await prisma.chat.updateMany({
      where: { id: chatId, sandboxId: chat.sandboxId, queueDispatchId: claimId },
      data: { queueDispatchId: null, queuePaused: true },
    })
  }
}
