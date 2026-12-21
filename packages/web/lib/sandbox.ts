/**
 * Sandbox orchestration helpers.
 *
 * Pulled out of the legacy /api/sandbox/* routes so the new
 * /api/chats/[chatId]/messages endpoint can drive sandbox lifecycle
 * directly without duplicating the bring-up sequence.
 */

import type { Daytona, Sandbox } from "@daytonaio/sdk"
import { randomUUID } from "crypto"
import { createSandbox as createDaytonaSandbox } from "@background-agents/sandbox-secrets"
import { createSandboxGit, GitRefNotFoundError } from "@background-agents/sandbox-git"
import { getRepoBranches } from "@background-agents/common"
import { installSkills, discoverInstalledSkills } from "@background-agents/sandbox-skills/sandbox"
import { TOKSCALE_VERSION, getActiveSnapshotName } from "@background-agents/sandbox-image"
import { SandboxOperationError, sandboxErrorDetails } from "@/lib/sandbox-error"
import { PATHS, SANDBOX_CONFIG } from "@/lib/constants"
import { NEW_REPOSITORY } from "@/lib/types"
import { prisma } from "@/lib/db/prisma"
import { sleep } from "@/lib/utils"
import { getSandboxOrExpired } from "@/lib/sandbox-lifecycle"
import { turnSecretsCreateParams, type ReadyTurnSecret } from "@/lib/server/turn-secrets"

/**
 * Sandbox ids we've already confirmed have tokscale this process lifetime, so
 * we skip the `which`/install probe on subsequent bring-ups of the same
 * sandbox. Best-effort: a cold serverless invocation just re-probes (cheap).
 */
const tokscaleReady = new Set<string>()

/**
 * Ensure tokscale (post-turn token/cost metering CLI) is on PATH in the
 * sandbox, installing it on demand.
 *
 * The snapshot pre-installs tokscale (see TOKSCALE_VERSION in
 * @background-agents/sandbox-image), but sandboxes created BEFORE that snapshot
 * bump won't have it. We probe once per sandbox at bring-up and `npm install
 * -g` it if missing, so metering works on long-lived pre-existing sandboxes
 * too. Best-effort: never throws — a failure just means that turn isn't metered.
 */
async function ensureTokscaleInstalled(sandbox: Sandbox): Promise<void> {
  const id = sandbox.id
  if (id && tokscaleReady.has(id)) return

  try {
    const probe = await sandbox.process.executeCommand(
      "which tokscale",
      undefined,
      undefined,
      15
    )
    if ((probe.exitCode ?? 1) === 0) {
      if (id) tokscaleReady.add(id)
      return
    }
  } catch {
    // fall through to install attempt
  }

  console.log(
    `[sandbox] tokscale missing in ${id ?? "?"}; installing tokscale@${TOKSCALE_VERSION}`
  )
  try {
    // Global installs land in root-owned /usr/local/lib; the sandbox runs as the
    // non-root `daytona` user, so we need sudo (granted NOPASSWD in the image).
    const install = await sandbox.process.executeCommand(
      `sudo npm install -g tokscale@${TOKSCALE_VERSION}`,
      undefined,
      undefined,
      180
    )
    if ((install.exitCode ?? 1) !== 0) {
      console.warn(
        `[sandbox] tokscale install failed in ${id ?? "?"}:`,
        (install.result ?? "").slice(0, 300)
      )
      return
    }
    if (id) tokscaleReady.add(id)
  } catch (err) {
    console.warn(`[sandbox] tokscale install threw in ${id ?? "?"}:`, err)
  }
}

const SANDBOX_RECOVERY_REQUIRED_MESSAGE = "Sandbox is in an error state. Open Check sandbox and choose Recover existing sandbox. Recovery may restore a backup, so the newest writes are not guaranteed."

/**
 * Ensure a sandbox is in the "started" state, handling the race condition
 * where multiple concurrent requests try to start the same sandbox.
 *
 * If the sandbox is already starting (409 Conflict), retries with backoff
 * until the start succeeds or times out.
 */
export async function ensureSandboxStarted(
  sandbox: Sandbox,
  timeoutSeconds = 120,
  options: { installTools?: boolean; allowRecover?: boolean } = {},
): Promise<void> {
  // Shared by explicit terminal, preview, cleanup, and send starts. Passive
  // reads never call this helper. Only the explicit recovery action opts into
  // restoring a backup. One deadline covers start/recovery/retries.
  const deadline = Date.now() + timeoutSeconds * 1000
  const remaining = () => {
    const seconds = Math.ceil((deadline - Date.now()) / 1000)
    if (seconds < 1) throw new SandboxOperationError("Sandbox start timed out. Check its state and try again.", "SANDBOX_UNAVAILABLE")
    return seconds
  }
  let currentState = sandbox.state
  if (currentState === "error") {
    if (sandbox.recoverable === false) {
      throw new SandboxOperationError("Sandbox is in an unrecoverable error state. Check Sandbox resources before trying again.", "SANDBOX_UNRECOVERABLE")
    }
    if (options.allowRecover !== true) throw new SandboxOperationError(SANDBOX_RECOVERY_REQUIRED_MESSAGE, "SANDBOX_RECOVERY_REQUIRED")
    await sandbox.recover(remaining())
    currentState = sandbox.state
    console.warn(`[sandbox] Recovered existing sandbox ${sandbox.id} after an explicit recovery request`)
  }

  if (currentState === "started") {
    // Already warm — still make sure tokscale is present (covers sandboxes
    // created before tokscale was added to the snapshot). Cached per sandbox.
    if (options.installTools !== false) await ensureTokscaleInstalled(sandbox)
    return
  }

  const maxAttempts = 5
  const baseDelayMs = 500

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await sandbox.start(remaining())
      if (options.installTools !== false) await ensureTokscaleInstalled(sandbox)
      return
    } catch (err: unknown) {
      // Handle race condition: another request is already starting this sandbox
      const isConflict =
        err instanceof Error &&
        ((err as { statusCode?: number }).statusCode === 409 ||
          err.message.includes("state change in progress"))

      if (!isConflict) {
        // start() can put a sandbox into an error state. Refresh to surface
        // recovery guidance, or recover within an explicitly authorized action.
        try {
          await sandbox.refreshData()
        } catch (refreshError) {
          // Failed observation is not proof of recoverability; preserve the
          // original start failure and the existing sandbox for another try.
          console.warn(`[sandbox] Could not refresh state after start failed for ${sandbox.id}:`,
            sandboxErrorDetails(refreshError))
          throw err
        }
        // refreshData mutates the SDK object. Use a fresh state snapshot for
        // both recovery and the already-started race below.
        currentState = sandbox.state
        if (currentState === "error" && sandbox.recoverable !== false) {
          if (options.allowRecover !== true) throw new SandboxOperationError(SANDBOX_RECOVERY_REQUIRED_MESSAGE, "SANDBOX_RECOVERY_REQUIRED")
          await sandbox.recover(remaining())
          if (options.installTools !== false) await ensureTokscaleInstalled(sandbox)
          return
        }
        if (currentState === "started") {
          if (options.installTools !== false) await ensureTokscaleInstalled(sandbox)
          return
        }
        throw err
      }

      // Last attempt - give up
      if (attempt === maxAttempts - 1) {
        throw new SandboxOperationError(
          `Sandbox failed to start after ${maxAttempts} attempts (state change in progress)`, "SANDBOX_UNAVAILABLE"
        )
      }

      // Exponential backoff: 500ms, 1s, 2s, 4s
      const delayMs = baseDelayMs * Math.pow(2, attempt)
      await sleep(delayMs)
    }
  }
}

export interface CreateSandboxOptions {
  daytona: Daytona
  /** "owner/repo" string, or NEW_REPOSITORY for a brand-new local repo. */
  repo: string
  baseBranch: string
  newBranch: string
  /** Required for non-NEW_REPOSITORY repos. Used for clone + push. */
  githubToken?: string
  /** First 8 chars are used in the sandbox name for traceability. */
  userId?: string
  /**
   * If true, attempt to restore an existing branch from remote instead of
   * creating a fresh one. Used when recreating a deleted sandbox.
   */
  restoreExistingBranch?: boolean
  /**
   * The turn's secrets, mounted from the start (see lib/server/turn-secrets).
   * Mounting at creation avoids the restart a sandbox created without
   * secrets would need later.
   */
  turnSecrets?: ReadyTurnSecret[]
  /**
   * Admin-only initial resources (GB), overriding the snapshot's own
   * defaults (`SNAPSHOT_RESOURCES` in @background-agents/sandbox-image).
   * Caller must have already validated/sanitized these — see
   * `sanitizeInitialResources` in lib/sandbox-resources.ts.
   */
  memory?: number
  disk?: number
}

export interface CreatedSandbox {
  sandbox: Awaited<ReturnType<Daytona["create"]>>
  sandboxId: string
  branch: string
  previewUrlPattern: string | undefined
  /** Always "project" in this repo, but returned so callers can plumb it through. */
  repoName: string
  /**
   * When restoreExistingBranch is true, indicates whether the branch was
   * successfully fetched from remote (true) or created fresh (false).
   */
  branchRestored?: boolean
}

function generateSandboxName(userId?: string): string {
  const uuid = randomUUID().split("-")[0]
  const userIdPrefix = userId ? userId.slice(0, 8) : "anon"
  return `backgrounder-${userIdPrefix}-${uuid}`
}

/**
 * Create a Daytona sandbox and prepare it for an agent run: clone the repo
 * (or git-init for NEW_REPOSITORY), set up author config, create the working
 * branch, and look up the preview URL pattern.
 */
export async function createSandboxForChat(
  options: CreateSandboxOptions
): Promise<CreatedSandbox> {
  const { daytona, repo, baseBranch, newBranch, githubToken, userId, restoreExistingBranch, turnSecrets, memory, disk } = options
  const isNewRepo = repo === NEW_REPOSITORY || repo === "__new__"
  const repoName = "project"
  let branchRestored: boolean | undefined

  let owner: string | undefined
  let repoApiName: string | undefined
  if (!isNewRepo) {
    if (!githubToken) {
      throw new Error("githubToken required for non-NEW_REPOSITORY chats")
    }
    const parts = repo.split("/")
    owner = parts[0]
    repoApiName = parts[1]
    if (!owner || !repoApiName) {
      throw new Error("Invalid repo format")
    }
  }

  const sandbox = await createDaytonaSandbox(
    daytona,
    {
      name: generateSandboxName(userId),
      snapshot: await getActiveSnapshotName(daytona),
      autoStopInterval: 5,
      autoDeleteInterval: 5760, // 4 days - auto-delete after being stopped for four days
      public: true,
      labels: {
        [SANDBOX_CONFIG.LABEL_KEY]: "true",
        repo: isNewRepo ? NEW_REPOSITORY : `${owner}/${repoApiName}`,
        branch: newBranch,
      },
      // Omitted entirely (not just `undefined`) when not overriding, so the
      // sandbox falls back to the snapshot's own defaults (SNAPSHOT_RESOURCES).
      ...(memory != null ? { memory } : {}),
      ...(disk != null ? { disk } : {}),
    },
    turnSecretsCreateParams(turnSecrets ?? [])
  )

  try {
    await sandbox.process.executeCommand(`mkdir -p ${PATHS.LOGS_DIR}`)

    const repoPath = `${PATHS.SANDBOX_HOME}/${repoName}`

    if (isNewRepo) {
      await sandbox.process.executeCommand(`mkdir -p ${repoPath}`)
      await sandbox.process.executeCommand(`cd ${repoPath} && git init -b main`)
      await sandbox.process.executeCommand(
        `cd ${repoPath} && git config user.email "agent@simplechat.dev" && git config user.name "Simple Chat Agent"`
      )
      await sandbox.process.executeCommand(
        `cd ${repoPath} && echo "# Project" > README.md && git add . && git commit -m "Initial commit"`
      )
      await sandbox.process.executeCommand(
        `cd ${repoPath} && git checkout -b ${newBranch}`
      )
    } else {
      const cloneUrl = `https://github.com/${owner}/${repoApiName}.git`
      const git = createSandboxGit(sandbox)

      // A repo the user picked can still be empty (e.g. just created via
      // "Create repository", no commits pushed yet) — there's nothing to
      // clone. Seed it the same way NEW_REPOSITORY chats do: init locally and
      // push, so this push is what creates `main`. That way there's never an
      // independently-created history on GitHub's side for the sandbox's later
      // work to conflict with.
      const existingBranches = await getRepoBranches(githubToken!, owner!, repoApiName!, {
        paginate: false,
        perPage: 1,
      })

      if (existingBranches.length === 0) {
        await sandbox.process.executeCommand(`mkdir -p ${repoPath}`)
        await sandbox.process.executeCommand(`cd ${repoPath} && git init -b ${baseBranch}`)
        await sandbox.process.executeCommand(
          `cd ${repoPath} && git config user.email "agent@simplechat.dev" && git config user.name "Simple Chat Agent"`
        )
        await sandbox.process.executeCommand(
          `cd ${repoPath} && echo "# Project" > README.md && git add . && git commit -m "Initial commit"`
        )
        await sandbox.process.executeCommand(`cd ${repoPath} && git remote add origin "${cloneUrl}"`)
        await git.push(repoPath, githubToken!)
      } else {
        await git.clone(cloneUrl, repoPath, baseBranch, undefined, githubToken!)
      }

      let gitName = "Simple Chat Agent"
      let gitEmail = "noreply@example.com"
      try {
        const ghRes = await fetch("https://api.github.com/user", {
          headers: {
            Authorization: `Bearer ${githubToken}`,
            Accept: "application/vnd.github.v3+json",
          },
        })
        if (ghRes.ok) {
          const ghUser = await ghRes.json()
          gitName = ghUser.name || ghUser.login
          gitEmail = `${ghUser.login}@users.noreply.github.com`
        }
      } catch {
        /* use defaults */
      }
      await sandbox.process.executeCommand(
        `cd ${repoPath} && git config user.email "${gitEmail}" && git config user.name "${gitName}"`
      )

      // Branch setup: either restore existing branch from remote or create new
      if (restoreExistingBranch) {
        try {
          await git.fetchBranch(repoPath, newBranch, githubToken!)
          await git.checkoutBranch(repoPath, newBranch)
          branchRestored = true
        } catch (err) {
          // Only fall back to baseBranch when we positively know the branch
          // was never pushed (GitRefNotFoundError from fetchBranch) — in that
          // case there's no real history to lose. Any other failure (auth
          // hiccup, network blip, transient GitHub error) must NOT silently
          // rebuild from a stale baseBranch tip: that would discard the
          // branch's real commits the moment something downstream (e.g. a
          // rebase) force-pushes this hollow branch over them. Rethrow
          // instead so the caller sees a real error and can retry.
          if (!(err instanceof GitRefNotFoundError)) {
            console.error(
              `[sandbox] Branch restore failed for "${newBranch}" with a non-ref-not-found error — refusing to fall back to baseBranch "${baseBranch}" to avoid discarding real history:`,
              err
            )
            throw err
          }
          console.error(
            `[sandbox] Branch "${newBranch}" not found on remote (never pushed) — falling back to baseBranch "${baseBranch}":`,
            err
          )
          await git.createBranch(repoPath, newBranch)
          await git.checkoutBranch(repoPath, newBranch)
          branchRestored = false
        }
      } else {
        await git.createBranch(repoPath, newBranch)
        await git.checkoutBranch(repoPath, newBranch)
      }
    }

    let previewUrlPattern: string | undefined
    try {
      const previewLink = await sandbox.getPreviewLink(SANDBOX_CONFIG.DEFAULT_PREVIEW_PORT)
      previewUrlPattern = previewLink.url.replace(
        String(SANDBOX_CONFIG.DEFAULT_PREVIEW_PORT),
        "{port}"
      )
    } catch {
      /* preview URLs not available */
    }

    return {
      sandbox,
      sandboxId: sandbox.id,
      branch: newBranch,
      previewUrlPattern,
      repoName,
      branchRestored,
    }
  } catch (error) {
    // Creation succeeded but setup did not; callers have no handle to clean up.
    console.warn(`[sandbox] Setup failed for sandbox ${sandbox.id}:`, sandboxErrorDetails(error))
    await deleteSandboxQuietly(daytona, sandbox.id)
    throw error
  }
}

export interface EnsureSandboxRunningOptions {
  daytona: Daytona
  chat: {
    id: string
    repo: string
    baseBranch: string | null
    branch: string | null
    sandboxId: string | null
    previewUrlPattern?: string | null
  }
  userId: string
  githubToken: string | null
  /** The turn's secrets, to mount if a sandbox has to be created. */
  turnSecrets?: ReadyTurnSecret[]
  /**
   * Preferred name for the fresh branch created when the chat has no
   * existing branch yet (first-time creation). Ignored when the chat already
   * has a branch to restore. Falls back to a random `agent/<id>` name.
   */
  newBranchHint?: string
  /**
   * Admin-only initial resources (GB) for a freshly created sandbox. Ignored
   * when reusing an existing sandbox (use the admin resize API for that).
   * Caller must have already validated/sanitized these (see
   * `sanitizeInitialResources` in lib/sandbox-resources.ts) — this layer
   * trusts whatever it's given.
   */
  resources?: { memory?: number; disk?: number }
}

export interface EnsuredSandboxRunning extends CreatedSandbox {
  /** True if a new sandbox had to be created; false if the existing one was reused. */
  createdSandbox: boolean
  /** Fresh resume pointer when another request attached the sandbox we reuse. */
  resolvedSessionId?: string | null
}

// API workers live at most five minutes. A dead creator can be replaced after
// seven; attachment is fenced by its claim even if a late worker returns.
const SANDBOX_CREATION_STALE_MS = 7 * 60_000
const SANDBOX_CREATION_WAIT_MS = 120_000

/**
 * Ensure a chat has a live, started sandbox: reuse the chat's existing one if
 * it's still alive, otherwise create a fresh one (first-time creation and
 * recreation after expiry are the same path — see `ensure-sandbox.ts` for why).
 * Persists the resolved sandbox id/branch onto the chat row either way.
 *
 * This is the one shared "reuse-or-create" implementation for any server
 * route that needs a running sandbox for a chat without message/agent-run
 * concerns layered on top (see `recreateChatSandbox` and `ensureSandboxForChat`
 * for callers that add their own extra bookkeeping on top of this).
 *
 * Allocation is serialized by a short database claim, without holding a
 * transaction open during Daytona calls. Waiting requests reread the chat
 * and reuse the winner; stale workers cannot overwrite a newer attachment.
 *
 * Returns null for the one genuinely unrecoverable case: a cloned repo with
 * no GitHub token to (re)clone from.
 */
export async function ensureSandboxRunning(
  options: EnsureSandboxRunningOptions
): Promise<EnsuredSandboxRunning | null> {
  const { daytona, chat, userId, githubToken, turnSecrets, newBranchHint, resources } = options

  // Reuse the chat's existing sandbox if it's still there.
  if (chat.sandboxId) {
    // Only a lookup 404 proves deletion. A failed start or recovery must
    // preserve the original sandbox and its session, even if it returns 404.
    const sandbox = await getSandboxOrExpired(daytona, chat.sandboxId)
    if (!(sandbox instanceof Response)) {
      await ensureSandboxStarted(sandbox)
      return {
        sandbox,
        sandboxId: chat.sandboxId,
        branch: chat.branch ?? "",
        previewUrlPattern: chat.previewUrlPattern ?? undefined,
        repoName: "project",
        createdSandbox: false,
      }
    }
    console.warn(`[sandbox] Sandbox ${chat.sandboxId} confirmed missing for chat ${chat.id}; creating a new one`)
  }

  const deadline = Date.now() + SANDBOX_CREATION_WAIT_MS
  const claimId = randomUUID()
  while (Date.now() < deadline) {
    const current = await prisma.chat.findUnique({ where: { id: chat.id }, select: {
      userId: true, repo: true, baseBranch: true, branch: true, sandboxId: true,
      previewUrlPattern: true, sessionId: true, status: true, queueDispatchId: true,
      sandboxCreationClaimId: true, sandboxCreationClaimedAt: true, updatedAt: true,
    } })
    if (!current || current.userId !== userId) throw new SandboxOperationError("Chat changed before sandbox creation.", "SANDBOX_UNAVAILABLE")
    // The input may predate another request's completed creation/replacement.
    if (current.sandboxId && current.sandboxId !== chat.sandboxId) {
      const existing = await getSandboxOrExpired(daytona, current.sandboxId)
      if (!(existing instanceof Response)) {
        await ensureSandboxStarted(existing)
        return { sandbox: existing, sandboxId: current.sandboxId, branch: current.branch ?? "",
          previewUrlPattern: current.previewUrlPattern ?? undefined, repoName: "project",
          createdSandbox: false, resolvedSessionId: current.sessionId }
      }
    }
    if (current.status === "running" || /^(cleanup|replace):/.test(current.queueDispatchId ?? "")) {
      throw new SandboxOperationError("Chat is busy. Try again after the current operation finishes.", "SANDBOX_UNAVAILABLE")
    }
    const claimed = await prisma.chat.updateMany({
      where: { id: chat.id, userId, sandboxId: current.sandboxId, updatedAt: current.updatedAt,
        sandboxCreationClaimId: current.sandboxCreationClaimId, status: { not: "running" },
        backgroundSessionId: null, activeAssistantMessageId: null, queueDispatchId: current.queueDispatchId,
        OR: [{ sandboxCreationClaimId: null }, { sandboxCreationClaimedAt: { lt: new Date(Date.now() - SANDBOX_CREATION_STALE_MS) } }] },
      data: { sandboxCreationClaimId: claimId, sandboxCreationClaimedAt: new Date(),
        ...(current.status === "creating" && current.sandboxCreationClaimId && current.sandboxCreationClaimedAt &&
          current.sandboxCreationClaimedAt.getTime() < Date.now() - SANDBOX_CREATION_STALE_MS ? { status: "ready" } : {}) },
    })
    if (claimed.count !== 1) { await sleep(250); continue }
    let created: CreatedSandbox | undefined
    let attached = false
    try {
      if (current.repo !== NEW_REPOSITORY && !githubToken) {
        const unavailable = await prisma.chat.updateMany({ where: { id: chat.id, sandboxId: current.sandboxId, sandboxCreationClaimId: claimId },
          data: { sandboxId: null, branch: null, previewUrlPattern: null, status: "error" } })
        if (unavailable.count !== 1) throw new SandboxOperationError("Chat changed before sandbox creation.", "SANDBOX_UNAVAILABLE")
        return null
      }
      created = await createSandboxForChat({ daytona, repo: current.repo, baseBranch: current.baseBranch,
        newBranch: current.branch ?? newBranchHint ?? `agent/${randomUUID().slice(0, 8)}`,
        githubToken: githubToken ?? undefined, userId, restoreExistingBranch: !!current.branch,
        turnSecrets, memory: resources?.memory, disk: resources?.disk })
      if (current.repo !== NEW_REPOSITORY) await installSkillsForRepo(created.sandbox, userId, current.repo)
      const association = await prisma.chat.updateMany({
        where: { id: chat.id, sandboxId: current.sandboxId, sandboxCreationClaimId: claimId,
          status: { not: "running" }, backgroundSessionId: null, activeAssistantMessageId: null },
        data: { sandboxId: created.sandboxId, branch: created.branch, previewUrlPattern: created.previewUrlPattern ?? null,
          sessionId: null, sandboxCreationClaimId: null, sandboxCreationClaimedAt: null },
      })
      attached = association.count === 1
      if (!attached) throw new SandboxOperationError("Chat changed before its sandbox could be attached.", "SANDBOX_UNAVAILABLE")
      // A send may have claimed the chat while an auxiliary start was working.
      // Preserve its creating status rather than allowing a second send in.
      await prisma.chat.updateMany({ where: { id: chat.id, sandboxId: created.sandboxId,
        status: { in: ["pending", "error"] }, backgroundSessionId: null, activeAssistantMessageId: null }, data: { status: "ready" } })
      return { ...created, createdSandbox: true, resolvedSessionId: null }
    } catch (error) {
      if (created && !attached) {
        try {
          // A lost database response can mean attachment actually committed.
          // Delete only after confirming this allocation is not referenced.
          const owner = await prisma.chat.findUnique({ where: { id: chat.id }, select: { sandboxId: true } })
          if (owner?.sandboxId !== created.sandboxId) await deleteSandboxQuietly(daytona, created.sandboxId)
        } catch (cleanupError) {
          // Retain compute when attachment cannot be checked; deleting might
          // destroy a sandbox whose attachment committed successfully.
          console.error("[sandbox] Could not check failed sandbox attachment:", { chatId: chat.id, sandboxId: created.sandboxId, ...sandboxErrorDetails(cleanupError) })
        }
      }
      throw error
    } finally {
      try {
        await prisma.chat.updateMany({ where: { id: chat.id, sandboxCreationClaimId: claimId },
          data: { sandboxCreationClaimId: null, sandboxCreationClaimedAt: null } })
      } catch (error) {
        // A dead database must not mask the original failure; the lease expires.
        console.error("[sandbox] Could not release sandbox creation claim:", { chatId: chat.id, claimId, ...sandboxErrorDetails(error) })
      }
    }
  }
  throw new SandboxOperationError("Sandbox is still being prepared. Try again shortly.", "SANDBOX_UNAVAILABLE")
}

export interface RecreateChatSandboxOptions {
  daytona: Daytona
  chat: { id: string; repo: string; baseBranch: string | null; branch: string | null }
  userId: string
  githubToken: string | null
}

/**
 * Recreate a chat's sandbox after it expired (auto-deleted by Daytona), and
 * persist the new id onto the chat row. Restores the chat's existing branch
 * from remote when it has one — the same semantics as the first message after
 * deletion in `ensure-sandbox.ts`, and as `/api/chats/[chatId]/sandbox/recreate`.
 *
 * Delegates the reuse-or-create core to `ensureSandboxRunning`; this wrapper
 * exists for callers that already know they want recreation semantics and
 * don't have (or want to pass) a `sandboxId` on `chat`.
 *
 * It is NOT appropriate for actions whose only copy of the data lived in the
 * dead sandbox's local working tree (e.g. pushing uncommitted local changes)
 * — that data is already gone the moment the sandbox expired, recreating
 * doesn't bring it back, and silently "succeeding" against an empty retry
 * would be misleading.
 *
 * Returns null for the one genuinely unrecoverable case: a cloned repo with
 * no GitHub token to re-clone from.
 */
export async function recreateChatSandbox(
  options: RecreateChatSandboxOptions
): Promise<CreatedSandbox | null> {
  const { daytona, chat, userId, githubToken } = options
  // No sandboxId on the chat here: this wrapper always means "treat as
  // expired/gone", so force the create path rather than attempting a reuse.
  const result = await ensureSandboxRunning({
    daytona,
    chat: { ...chat, sandboxId: null },
    userId,
    githubToken,
  })
  return result
}

/**
 * Upload files to an existing sandbox under destDir, resolving filename
 * conflicts with -1, -2, …, -timestamp suffixes. The directory is created if
 * it doesn't exist. Returns the destination paths.
 */
export async function uploadFilesToSandbox(
  sandbox: Awaited<ReturnType<Daytona["get"]>>,
  destDir: string,
  files: File[]
): Promise<string[]> {
  await sandbox.process.executeCommand(`mkdir -p '${destDir}'`)
  const paths: string[] = []
  for (const file of files) {
    const resolvedName = await resolveFilename(sandbox, destDir, file.name)
    const destPath = `${destDir}/${resolvedName}`
    const buffer = Buffer.from(await file.arrayBuffer())
    await sandbox.fs.uploadFile(buffer, destPath)
    paths.push(destPath)
  }
  return paths
}

async function resolveFilename(
  sandbox: Awaited<ReturnType<Daytona["get"]>>,
  destDir: string,
  filename: string
): Promise<string> {
  if (!(await fileExists(sandbox, `${destDir}/${filename}`))) return filename

  const lastDot = filename.lastIndexOf(".")
  const hasExt = lastDot > 0
  const base = hasExt ? filename.slice(0, lastDot) : filename
  const ext = hasExt ? filename.slice(lastDot) : ""

  for (let counter = 1; counter < 100; counter++) {
    const candidate = `${base}-${counter}${ext}`
    if (!(await fileExists(sandbox, `${destDir}/${candidate}`))) return candidate
  }
  return `${base}-${Date.now()}${ext}`
}

async function fileExists(
  sandbox: Awaited<ReturnType<Daytona["get"]>>,
  path: string
): Promise<boolean> {
  try {
    const result = await sandbox.process.executeCommand(`test -e "${path}" && echo "exists"`)
    return result.result?.trim() === "exists"
  } catch {
    return false
  }
}

/**
 * Best-effort sandbox deletion used in the failure path of message
 * orchestration. Errors are swallowed because they're already happening
 * inside another error handler.
 */
export async function deleteSandboxQuietly(
  daytona: Daytona,
  sandboxId: string
): Promise<void> {
  try {
    const sandbox = await daytona.get(sandboxId)
    await sandbox.delete()
  } catch (err) {
    console.error("[sandbox] Failed to delete sandbox:", sandboxId, sandboxErrorDetails(err))
  }
}

/**
 * Discover installed skills in a sandbox for a given repo path.
 *
 * Scans .agents/skills/ and parses SKILL.md frontmatter for each installed
 * skill. Returns a catalog suitable for injection into the system prompt.
 * Best-effort — returns an empty array on any error.
 */
export async function discoverSkillsForRepo(
  sandbox: Awaited<ReturnType<Daytona["get"]>>,
  repoPath: string
): Promise<{ name: string; description: string; location: string }[]> {
  try {
    const skills = await discoverInstalledSkills(sandbox, repoPath)
    if (skills.length > 0) {
      console.log(`[sandbox] Discovered ${skills.length} skill(s) in ${repoPath}`)
    }
    return skills
  } catch (err) {
    console.error("[sandbox] discoverSkillsForRepo failed:", err)
    return []
  }
}

/**
 * Install all repo-scoped skills into a sandbox.
 *
 * Called during sandbox creation/restoration to ensure skills are present
 * before the agent starts. Pre-validates each skill via --list to avoid
 * installing stale/renamed skills. Best-effort — individual failures are
 * logged but don't abort the overall sandbox setup.
 */
export async function installSkillsForRepo(
  sandbox: Awaited<ReturnType<Daytona["get"]>>,
  userId: string,
  repo: string
): Promise<{ installed: number; total: number }> {

  const skills = await prisma.skill.findMany({
    where: { userId, repo },
    orderBy: { createdAt: "asc" },
  })

  if (skills.length === 0) return { installed: 0, total: 0 }

  const repoPath = `${PATHS.SANDBOX_HOME}/project`

  const result = await installSkills(
    sandbox,
    repoPath,
    skills.map((s) => ({ id: s.id, fullHandle: s.fullHandle, archive: s.archive })),
    async (id) => {
      console.warn(`[sandbox] Removing stale skill DB record (confirmed not found): ${id}`)
      await prisma.skill.delete({ where: { id } }).catch(() => {})
    }
  )

  const failed = result.batchResults.filter((r) => r.status === "failed")
  if (failed.length > 0) {
    console.warn(
      `[sandbox] ${failed.length} skill install(s) failed transiently for ${repo} (DB records kept, will retry on next sandbox creation):`,
      failed.map((r) => `${r.fullHandle}: ${r.error ?? "unknown error"}`).join("; ")
    )
  }

  if (result.installed > 0) {
    console.log(
      `[sandbox] Installed ${result.installed}/${result.total} skills for ${repo}`
    )
  }

  return { installed: result.installed, total: result.total }
}
