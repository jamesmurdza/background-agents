import { NextRequest } from "next/server"
import { Daytona } from "@daytonaio/sdk"
import { prisma } from "@/lib/db/prisma"
import { getChatWithAuth, isAuthError, notFound, requireAuth, serverConfigError } from "@/lib/db/api-helpers"
import { PATHS } from "@/lib/constants"
import { ensureSandboxStarted } from "@/lib/sandbox"
import { uploadFilesToSandbox } from "@/lib/sandbox-files"
import { getSandboxOrExpired } from "@/lib/sandbox-lifecycle"
import {
  enqueuePrompt,
  QueueIdConflict,
  toQueuedMessage,
  type QueueInput,
} from "@/lib/server/prompt-queue"
import { readTerminalQueueRecovery, recoverTerminalQueue } from "@/lib/server/queue-recovery"
import { readPayloadAndFiles } from "../messages/_lib/parse-request"

// Attachments may have to wait for a stopped sandbox to start.
export const maxDuration = 300

type Params = { params: Promise<{ chatId: string }> }

function validInput(value: unknown, hasFiles: boolean): QueueInput | null {
  if (!value || typeof value !== "object") return null
  const v = value as Record<string, unknown>
  const content = typeof v.content === "string" ? v.content.trim() : ""
  const clientId = typeof v.clientId === "string" ? v.clientId : ""
  const agent = typeof v.agent === "string" ? v.agent : ""
  const model = typeof v.model === "string" ? v.model : ""
  if (!clientId || clientId.length > 128 || (!content && !hasFiles) || content.length > 100_000 || !agent || !model) return null
  const reasoningEffort = typeof v.reasoningEffort === "string" && v.reasoningEffort ? v.reasoningEffort : undefined
  return { clientId, content, agent, model, reasoningEffort }
}

async function authorizedChat(chatId: string) {
  const auth = await requireAuth()
  if (isAuthError(auth)) return { error: auth }
  const chat = await getChatWithAuth(chatId, auth.userId)
  if (!chat) return { error: notFound("Chat not found") }
  return { chat }
}

/** Upload attachments now, so the queue only has to remember where they are. */
async function uploadAttachments(sandboxId: string | null, files: File[]): Promise<string[] | Response> {
  if (!sandboxId) return Response.json({ error: "This chat has no sandbox to upload the files to" }, { status: 409 })
  const apiKey = process.env.DAYTONA_API_KEY
  if (!apiKey) return serverConfigError("DAYTONA_API_KEY")
  const sandbox = await getSandboxOrExpired(new Daytona({ apiKey }), sandboxId)
  if (sandbox instanceof Response) return sandbox
  await ensureSandboxStarted(sandbox, 120, { installTools: false })
  return uploadFilesToSandbox(sandbox, PATHS.UPLOADS_DIR, files)
}

/** Current queue state for a chat, used to sync independent browsers. */
export async function GET(_req: NextRequest, { params }: Params): Promise<Response> {
  const { chatId } = await params
  const auth = await authorizedChat(chatId)
  if (auth.error) return auth.error
  const chat = await prisma.chat.findUniqueOrThrow({
    where: { id: chatId },
    select: {
      updatedAt: true,
      status: true, queuePaused: true, sandboxId: true, backgroundSessionId: true, activeAssistantMessageId: true,
      _count: { select: { messages: true } },
      messages: { orderBy: { timestamp: "desc" }, take: 1, select: { id: true } },
      queuedPrompts: {
        where: { status: { in: ["queued", "dispatching"] } },
        orderBy: { position: "asc" },
      },
    },
  })
  const recovery = chat.status === "error" ? await readTerminalQueueRecovery(chatId) : null
  return Response.json({
    updatedAt: chat.updatedAt.getTime(),
    messageCount: chat._count.messages,
    lastMessageId: chat.messages[0]?.id ?? null,
    status: chat.status,
    queuePaused: chat.queuePaused,
    sandboxId: chat.sandboxId,
    backgroundSessionId: chat.backgroundSessionId,
    activeAssistantMessageId: chat.activeAssistantMessageId,
    queuedMessages: chat.queuedPrompts.map(toQueuedMessage),
    recoverableAssistantMessageId: recovery?.updatedAt === chat.updatedAt.getTime() ? recovery.assistantMessageId : null,
  })
}

/** Enqueue a new prompt. Retrying with the same clientId is idempotent. */
export async function POST(req: NextRequest, { params }: Params): Promise<Response> {
  const { chatId } = await params
  const auth = await authorizedChat(chatId)
  if (auth.error) return auth.error
  let body: Awaited<ReturnType<typeof readPayloadAndFiles>>
  try {
    body = await readPayloadAndFiles(req)
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 })
  }
  if (body instanceof Response) return body
  const { payload, files } = body

  try {
    const input = validInput(payload, files.length > 0)
    if (!input) return Response.json({ error: "Invalid queued prompt" }, { status: 400 })
    if (files.length > 0) {
      const uploaded = await uploadAttachments(auth.chat.sandboxId, files)
      if (uploaded instanceof Response) return uploaded
      input.uploadedFiles = uploaded
    }
    // Uploading takes a few seconds. If the user pressed Stop meanwhile, leave
    // the queue paused.
    const item = await enqueuePrompt(chatId, input, { resume: files.length === 0 || auth.chat.queuePaused })
    return Response.json({ queuedMessage: toQueuedMessage(item) }, { status: 201 })
  } catch (error) {
    if (error instanceof QueueIdConflict) {
      return Response.json({ error: error.message }, { status: 409 })
    }
    console.error("[queue] Failed to enqueue prompt:", error)
    return Response.json({ error: "Failed to save queued prompt" }, { status: 500 })
  }
}

/** Pause or resume server-side dispatch. */
export async function PATCH(req: NextRequest, { params }: Params): Promise<Response> {
  const { chatId } = await params
  const auth = await authorizedChat(chatId)
  if (auth.error) return auth.error
  let body: { paused?: unknown; recoverTerminal?: unknown; updatedAt?: unknown; assistantMessageId?: unknown }
  try {
    body = await req.json()
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 })
  }
  if (typeof body.paused !== "boolean") {
    return Response.json({ error: "paused must be a boolean" }, { status: 400 })
  }
  if (body.recoverTerminal === true) {
    if (body.paused || typeof body.updatedAt !== "number" || !Number.isSafeInteger(body.updatedAt) || body.updatedAt < 0 ||
        typeof body.assistantMessageId !== "string" || !body.assistantMessageId || body.assistantMessageId.length > 200) {
      return Response.json({ error: "Invalid terminal recovery request" }, { status: 400 })
    }
    const recovered = await recoverTerminalQueue(chatId, { updatedAt: body.updatedAt, assistantMessageId: body.assistantMessageId })
    if (!recovered) return Response.json({ error: "The failed turn cannot be safely continued yet. Reload the chat." }, { status: 409 })
    return Response.json({ queuePaused: false })
  }
  await prisma.chat.update({ where: { id: chatId }, data: { queuePaused: body.paused } })
  return Response.json({ queuePaused: body.paused })
}
