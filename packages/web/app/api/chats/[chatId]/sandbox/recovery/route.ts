import { randomUUID } from "node:crypto"
import { Daytona } from "@daytonaio/sdk"
import { SandboxOperationError, sandboxErrorDetails } from "@/lib/sandbox-error"
import { newMaintenanceLease } from "@/lib/server/maintenance-lease"
import { prisma } from "@/lib/db/prisma"
import { badRequest, getGitHubToken, isAuthError, notFound, requireAuth, serverConfigError } from "@/lib/db/api-helpers"
import { getSandboxOrExpired } from "@/lib/sandbox-lifecycle"
import { createSandboxForChat, deleteSandboxQuietly, ensureSandboxStarted } from "@/lib/sandbox"
import { installSkillsForRepo } from "@/lib/sandbox-skills"
import { verifySandboxStorage } from "@/lib/sandbox-storage"
import { NEW_REPOSITORY } from "@/lib/types"

export const maxDuration = 300

type Context = { params: Promise<{ chatId: string }> }

/** Check again is read-only, including for sandboxes Daytona cannot recover. */
export async function GET(req: Request, { params }: Context) {
  const auth = await requireAuth()
  if (isAuthError(auth)) return auth
  const { chatId } = await params
  const chat = await prisma.chat.findUnique({ where: { id: chatId }, select: { userId: true, sandboxId: true } })
  if (!chat || chat.userId !== auth.userId) return notFound("Chat not found")
  if (!chat.sandboxId || chat.sandboxId !== new URL(req.url).searchParams.get("sandboxId")) return badRequest("The sandbox changed. Reload the chat.")
  const apiKey = process.env.DAYTONA_API_KEY
  if (!apiKey) return serverConfigError("DAYTONA_API_KEY")
  try {
    const sandbox = await getSandboxOrExpired(new Daytona({ apiKey, requestTimeoutMs: 15_000 }), chat.sandboxId)
    if (sandbox instanceof Response) return sandbox
    return Response.json({ state: sandbox.state, recoverable: sandbox.recoverable ?? null }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    console.warn("[sandbox-recovery] State check failed:", sandboxErrorDetails(error))
    return Response.json({ error: "Could not check the sandbox. Try again; its files have not been replaced." }, { status: 503 })
  }
}

/** Recovery first. Replacement requires a fresh nonrecoverable error AND explicit consent. */
export async function POST(req: Request, { params }: Context) {
  const auth = await requireAuth()
  if (isAuthError(auth)) return auth
  const { chatId } = await params
  const body: unknown = await req.json().catch(() => null)
  if (!body || typeof body !== "object" || !("sandboxId" in body) || typeof body.sandboxId !== "string" ||
      !("action" in body) || (body.action !== "recover" && body.action !== "replace")) return badRequest("Invalid recovery request")
  const chat = await prisma.chat.findUnique({ where: { id: chatId } })
  if (!chat || chat.userId !== auth.userId) return notFound("Chat not found")
  if (!chat.sandboxId || chat.sandboxId !== body.sandboxId) return badRequest("The sandbox changed. Reload the chat.")
  if (body.action === "replace" && (!("confirmDataLoss" in body) || body.confirmDataLoss !== true)) return badRequest("Confirm that local files and unpushed work will not be carried over")
  const apiKey = process.env.DAYTONA_API_KEY
  if (!apiKey) return serverConfigError("DAYTONA_API_KEY")
  const claimId = newMaintenanceLease("replace")
  const reserved = await prisma.chat.updateMany({
    where: { id: chatId, userId: auth.userId, sandboxId: chat.sandboxId, sandboxCreationClaimId: null, status: { in: ["pending", "ready", "error"] },
      backgroundSessionId: null, activeAssistantMessageId: null, queueDispatchId: null },
    data: { queueDispatchId: claimId, lastActiveAt: new Date() },
  })
  if (reserved.count !== 1) return Response.json({ error: "The chat is busy. Stop the agent before recovering its sandbox." }, { status: 409 })
  let operation = "lookup sandbox"
  try {
    const daytona = new Daytona({ apiKey, requestTimeoutMs: 15_000 })
    const oldSandbox = await getSandboxOrExpired(daytona, chat.sandboxId)
    if (oldSandbox instanceof Response) return oldSandbox
    if (body.action === "recover") {
      operation = "recover existing sandbox"
      await ensureSandboxStarted(oldSandbox, 120, { installTools: false, allowRecover: true })
      operation = "verify recovered storage"
      await verifySandboxStorage(oldSandbox)
      return Response.json({ recovered: true })
    }
    // Undefined recoverability and request failures are not proof of data loss.
    if (oldSandbox.state !== "error" || oldSandbox.recoverable !== false) {
      return Response.json({ error: "Replacement is only available for a confirmed unrecoverable sandbox. Check again or try recovery first." }, { status: 409 })
    }
    const local = chat.repo === NEW_REPOSITORY || chat.repo === "__new__"
    const githubToken = local ? null : await getGitHubToken(auth.userId)
    if (!local && !githubToken) return Response.json({ error: "Reconnect GitHub before replacing this sandbox." }, { status: 409 })
    // Daytona reports both allocations in GiB, the same units accepted by create.
    // Never silently replace a customized sandbox with snapshot defaults.
    const { memory, disk } = oldSandbox
    if (!Number.isFinite(memory) || memory <= 0 || !Number.isFinite(disk) || disk <= 0) {
      return Response.json({ error: "Could not read the existing sandbox's memory and disk settings. Check again before replacing it.", code: "SANDBOX_UNAVAILABLE" }, { status: 503 })
    }
    operation = "create replacement"
    const created = await createSandboxForChat({ daytona, repo: chat.repo, baseBranch: chat.baseBranch ?? "main",
      newBranch: chat.branch ?? `agent/${randomUUID().slice(0, 8)}`, restoreExistingBranch: !!chat.branch,
      githubToken: githubToken ?? undefined, userId: auth.userId, memory, disk })
    try {
      operation = "install repository skills"
      if (!local) await installSkillsForRepo(created.sandbox, auth.userId, chat.repo)
      operation = "attach replacement and save notice"
      await prisma.$transaction(async (tx) => {
        const attached = await tx.chat.updateMany({
          where: { id: chatId, sandboxId: chat.sandboxId, queueDispatchId: claimId, backgroundSessionId: null, activeAssistantMessageId: null },
          data: { sandboxId: created.sandboxId, branch: created.branch, previewUrlPattern: created.previewUrlPattern ?? null,
            sessionId: null, backgroundSessionId: null, activeAssistantMessageId: null, finalizationClaimId: null,
            finalizationClaimedAt: null, queueDispatchId: null, queuePaused: true, status: "ready" },
        })
        if (attached.count !== 1) throw new Error("Chat changed before replacement could be attached")
        await tx.message.create({ data: {
          id: claimId, chatId, role: "assistant", timestamp: BigInt(Date.now()),
          content: `Sandbox replaced with your confirmation. Local files and unpushed work were not copied. ${created.branchRestored ? "The remote branch was restored." : "A fresh working branch was prepared."} The previous sandbox (${chat.sandboxId}) was not deleted by this action; ask an admin or Daytona support about recovery before its retention period ends.`,
        } })
      })
    } catch (error) {
      // The transaction rolled back, so only the new, unattached sandbox is
      // disposable. Keep the original sandbox available for recovery.
      await deleteSandboxQuietly(daytona, created.sandboxId)
      throw error
    }
    return Response.json({ replaced: true, sandboxId: created.sandboxId })
  } catch (error) {
    console.warn("[sandbox-recovery] Action failed:", { chatId, sandboxId: chat.sandboxId, action: body.action, operation, ...sandboxErrorDetails(error) })
    if (error instanceof SandboxOperationError) {
      return Response.json({ error: error.message, code: error.code }, { status: 409 })
    }
    return Response.json({ error: "Could not complete sandbox recovery. Check again, or ask an admin to check Daytona. Your transcript is kept.", code: "SANDBOX_UNAVAILABLE" }, { status: 503 })
  } finally {
    await prisma.chat.updateMany({ where: { id: chatId, queueDispatchId: claimId }, data: { queueDispatchId: null } })
  }
}
