import { Daytona } from "@daytonaio/sdk"
import { sandboxErrorDetails } from "@/lib/sandbox-error"
import { prisma } from "@/lib/db/prisma"
import { badRequest, isAuthError, notFound, requireAuth, serverConfigError } from "@/lib/db/api-helpers"
import { getSandboxOrExpired } from "@/lib/sandbox-lifecycle"
import { readSandboxStorage } from "@/lib/sandbox-storage"

export const maxDuration = 60

/** Passive owner-only probe. Never starts, recovers, or calls refreshActivity. */
export async function GET(req: Request, { params }: { params: Promise<{ chatId: string }> }) {
  const auth = await requireAuth()
  if (isAuthError(auth)) return auth
  const { chatId } = await params
  const sandboxId = new URL(req.url).searchParams.get("sandboxId")
  if (!sandboxId) return badRequest("Missing sandboxId")
  const chat = await prisma.chat.findUnique({ where: { id: chatId }, select: { userId: true, sandboxId: true } })
  if (!chat || chat.userId !== auth.userId) return notFound("Chat not found")
  if (chat.sandboxId !== sandboxId) return Response.json({ error: "The sandbox changed. Reload the chat." }, { status: 409 })
  const apiKey = process.env.DAYTONA_API_KEY
  if (!apiKey) return serverConfigError("DAYTONA_API_KEY")

  try {
    const daytona = new Daytona({ apiKey, requestTimeoutMs: 15_000 })
    const sandbox = await getSandboxOrExpired(daytona, sandboxId)
    if (sandbox instanceof Response) return sandbox
    const capacity = sandbox.state === "started" ? await readSandboxStorage(sandbox) : null
    return Response.json({ sandboxId, capacity }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    // Polling failure does not establish disk exhaustion or agent failure.
    console.warn(`[sandbox-storage] Passive probe failed for chat ${chatId}:`, sandboxErrorDetails(error))
    return Response.json({ error: "Could not check sandbox storage." }, { status: 503 })
  }
}
