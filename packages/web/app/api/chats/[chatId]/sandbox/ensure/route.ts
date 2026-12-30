import { Daytona } from "@daytonaio/sdk"
import { NEW_REPOSITORY } from "@/lib/types"
import { prisma } from "@/lib/db/prisma"
import { ensureSandboxRunning } from "@/lib/sandbox"
import { sandboxErrorDetails } from "@/lib/sandbox-error"
import { sanitizeInitialResources } from "@/lib/sandbox-resources"
import { autoPushChat } from "@/lib/git/auto-push"
import { PATHS } from "@/lib/constants"
import {
  requireAuth,
  isAuthError,
  getChatWithAuth,
  notFound,
  serverConfigError,
  internalError,
  getGitHubToken,
} from "@/lib/db/api-helpers"

/**
 * POST /api/chats/[chatId]/sandbox/ensure
 *
 * Make sure a chat has a running sandbox, without touching messages, agent
 * runs, or turns. For actions that need a live sandbox but aren't sending a
 * message — e.g. opening a Terminal on a chat that was just materialized
 * from a draft.
 *
 * Reuses the chat's existing sandbox if it's still alive; otherwise creates
 * one via the same path as first-time creation / recreation after expiry
 * (see `ensureSandboxRunning` in lib/sandbox.ts).
 *
 * `/api/chats/[chatId]/sandbox/recreate` re-exports this same handler — the
 * two routes are behaviorally identical, `recreate` just gives the preview
 * panel a URL matching its "recreate" mental model.
 *
 * Body: {} or { resources?: { memory?: number; disk?: number }, releaseDraftCreating?: boolean, publishBranch?: boolean }
 *   (chatId comes from the route param). `resources` only takes effect when a
 *   fresh sandbox is actually being created (ignored when reusing an existing
 *   one) and only for admins — see `sanitizeInitialResources`.
 *   `releaseDraftCreating` flips the "creating" status a just-materialized
 *   draft was created with to "ready" once the sandbox is up.
 *   `publishBranch` pushes the chat's branch to GitHub (the same push that ends
 *   every agent turn), so /merge, /rebase and /pr run straight from a new chat
 *   behave exactly as they would after a first message.
 * Responses:
 *   200 { sandboxId, previewUrlPattern, branch }
 *   404 — chat not found / not owned by caller
 *   410 { error: "SANDBOX_NOT_FOUND" } — cloned repo with no GitHub token to
 *     (re)clone (the one genuinely unrecoverable case, same as ensure-sandbox.ts)
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ chatId: string }> }
) {
  const { chatId } = await params

  const auth = await requireAuth()
  if (isAuthError(auth)) return auth

  const chat = await getChatWithAuth(chatId, auth.userId)
  if (!chat) return notFound("Chat not found")

  const daytonaApiKey = process.env.DAYTONA_API_KEY
  if (!daytonaApiKey) return serverConfigError("DAYTONA_API_KEY")
  const daytona = new Daytona({ apiKey: daytonaApiKey })

  const isNewRepo = chat.repo === NEW_REPOSITORY || chat.repo === "__new__"
  const githubToken = isNewRepo ? null : await getGitHubToken(auth.userId)

  const body = await req.json().catch(() => ({}))
  const resources = await sanitizeInitialResources(auth.userId, body?.resources)

  try {
    const ensured = await ensureSandboxRunning({ daytona, chat, userId: auth.userId, githubToken, resources })
    if (!ensured) {
      return Response.json(
        { error: "SANDBOX_NOT_FOUND", message: "Sandbox not found. GitHub re-authentication required to recreate." },
        { status: 410 }
      )
    }

    if (body?.publishBranch === true && !isNewRepo && ensured.branch) {
      // autoPushChat records its own "Push failed" chat message; the git action
      // that asked for this push then fails with its own message too.
      await autoPushChat({
        sandbox: ensured.sandbox,
        repoPath: `${PATHS.SANDBOX_HOME}/${ensured.repoName}`,
        chatId,
        userId: auth.userId,
        branch: ensured.branch,
      })
    }

    // A draft materialized for this request is created as "creating" so the
    // composer stays locked while the sandbox boots (materializeDraftChat in
    // lib/sandbox-client.ts). ensureSandboxRunning deliberately leaves
    // "creating" alone (it may belong to an in-flight send), so release it
    // here — only on the caller's explicit say-so, since sends are rejected
    // while a chat is "creating" and nothing else can own that status.
    if (body?.releaseDraftCreating === true) {
      await prisma.chat.updateMany({
        where: { id: chatId, status: "creating", queueDispatchId: null, sandboxCreationClaimId: null,
          backgroundSessionId: null, activeAssistantMessageId: null },
        data: { status: "ready" },
      })
    }

    return Response.json({
      sandboxId: ensured.sandboxId,
      previewUrlPattern: ensured.previewUrlPattern ?? null,
      branch: ensured.branch,
    })
  } catch (error) {
    // Never orphan a running turn because an auxiliary sandbox start failed.
    try {
      await prisma.chat.updateMany({
        where: { id: chatId, sandboxCreationClaimId: null, status: { in: ["creating", "pending", "ready"] } }, data: { status: "error" },
      })
    } catch (statusError) {
      // Status persistence is best-effort; still return the original sandbox failure.
      console.error("[sandbox-ensure] Could not persist error status:", {
        chatId, sandboxId: chat.sandboxId, ...sandboxErrorDetails(statusError),
      })
    }
    return internalError(error)
  }
}
