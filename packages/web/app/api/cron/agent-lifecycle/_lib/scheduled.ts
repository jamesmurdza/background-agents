import { Daytona, type Sandbox } from "@daytonaio/sdk"
import { Prisma } from "@prisma/client"
import { randomUUID } from "crypto"
import { format } from "date-fns"
import { createSandboxGit } from "@background-agents/sandbox-git"
import { getEnvForModel, resolveCliModel, ENDPOINT_MODEL_PREFIX, type Agent } from "@background-agents/common"
import { getUserEndpoints } from "@/lib/server/custom-endpoints"

import { prisma } from "@/lib/db/prisma"
import { decryptUserCredentials, getUserCredentials } from "@/lib/db/api-helpers"
import { logActivityAsync } from "@/lib/db/activity-log"
import { checkSharedPoolUsage, UsageLimitError } from "@/lib/db/usage-limit"
import { getSharedClaudeAccessToken } from "@/lib/claude-credentials"
import { buildSharedClaudeEnv } from "@/lib/server/claude-token-auth"
import type { ClaudeRunToken } from "@/lib/server/subscription-secrets"
import { getUserClaudeAccessToken } from "@/lib/server/user-claude-credentials"
import { applyCodexCredentials } from "@/lib/server/codex-credentials"
import { meterAssistantTurn } from "@/lib/server/token-metering"
import { meterTurnNow } from "./meter-turn"
import { buildUsageMeta } from "@/lib/server/shared-pool"
import { toSecretMarker } from "@background-agents/sandbox-secrets"
import {
  applyTurnSecretsToEnv,
  ensureTurnSecrets,
  mountTurnSecrets,
  planTurnSecrets,
  poolSecretOf,
} from "@/lib/server/turn-secrets"
import { PATHS } from "@/lib/constants"
import { NEW_REPOSITORY } from "@/lib/types"
import { createSandboxForChat, deleteSandboxQuietly } from "@/lib/sandbox"
import {
  createBackgroundAgentSession,
  finalizeTurn,
  type AgentSnapshot,
} from "@/lib/agent-session"
import { stripNullBytes, stripNullBytesDeep } from "@/lib/db/pg-sanitize"
import { loadMcpConnections } from "@/lib/mcp/agent-servers"
import { notifyScheduledRunFinished } from "@/lib/server/email/scheduled-run-notify"

import { getUserPushOptions } from "@/lib/git/push-options"
import type { ScheduledJobRunWithJob } from "./types"

// =============================================================================
// Job Execution
// =============================================================================

export async function startJobExecution(
  job: Prisma.ScheduledJobGetPayload<object>,
  run: Prisma.ScheduledJobRunGetPayload<object>,
  daytona: Daytona
) {
  const isRepoLess = job.repo === NEW_REPOSITORY

  // 0. Enforce the daily balance before spending anything.
  //
  // Scheduled runs draw on the same shared pools as interactive turns and are
  // metered the same way (step 9 below stamps the pool; the run finalizer
  // reports the tokens), so without this a job left enabled on a spent balance
  // keeps spending — every tick — while the chat UI refuses to send. Checked
  // here rather than in the trigger routes so cron dispatch, "Run now" and
  // webhooks are all covered by the one gate. Own-key, custom-endpoint,
  // free-model and Unlimited-plan runs are uncapped and pass straight through.
  const usage = await checkSharedPoolUsage(
    job.userId,
    job.agent as Agent,
    job.model ?? undefined
  )
  if (!usage.allowed) {
    logActivityAsync(job.userId, "daily_limit_reached", {
      provider: usage.provider,
      agent: job.agent,
      model: job.model ?? undefined,
      used: usage.used,
      limit: usage.limit,
      resetAt: usage.resetAt.toISOString(),
      source: "scheduled-job",
      jobRunId: run.id,
    })
    throw new UsageLimitError(usage)
  }

  // Validate shared authentication before provisioning a chat or sandbox.
  let credentials = await getUserCredentials(job.userId)
  const customEndpoints = await getUserEndpoints(job.userId)
  // A Claude subscription run, shared or the user's own, gets its token
  // through the token runner; refresh tokens stay on the server.
  let claudeToken: ClaudeRunToken | undefined
  if (job.agent === "claude-code" && !job.model?.startsWith(ENDPOINT_MODEL_PREFIX)) {
    claudeToken = credentials.CLAUDE_CODE_CREDENTIALS
      ? { source: "own", token: await getUserClaudeAccessToken(job.userId) }
      : { source: "shared", token: await getSharedClaudeAccessToken() }
  }

  // 1. Get GitHub token for the user — required for cloned repos, optional
  //    for repo-less jobs (the sandbox never reaches out to GitHub, though
  //    MCP servers may still want a token of their own).
  const account = await prisma.account.findFirst({
    where: { userId: job.userId, provider: "github" },
    select: { access_token: true },
  })

  if (!isRepoLess && !account?.access_token) {
    throw new Error("GitHub account not linked")
  }

  // 2. Create chat for this run
  const chat = await prisma.chat.create({
    data: {
      userId: job.userId,
      repo: job.repo,
      baseBranch: job.baseBranch,
      agent: job.agent,
      model: job.model,
      status: "running",
    },
  })

  // 3. Link chat to run (hides from sidebar via scheduledJobRun relation)
  await prisma.scheduledJobRun.update({
    where: { id: run.id },
    data: { chatId: chat.id, status: "running" },
  })

  // 4. Determine base branch (may be from last run if continueFromLastRun is
  //    enabled). Only applies to repo-backed jobs — repo-less sandboxes have
  //    no remote, so we carry context forward via the prompt instead (see
  //    step 8 below).
  let effectiveBaseBranch = job.baseBranch

  if (job.continueFromLastRun && !isRepoLess) {
    // Find the last successful run with commits
    const lastSuccessfulRun = await prisma.scheduledJobRun.findFirst({
      where: {
        jobId: job.id,
        status: "completed",
        commitCount: { gt: 0 },
        branch: { not: null },
      },
      orderBy: { completedAt: "desc" },
    })

    if (lastSuccessfulRun?.branch) {
      // Check if we should use this run's branch
      // - If no PR was created, use it (commits exist but weren't PR'd)
      // - If PR exists, check its state via GitHub API
      let shouldContinueFromRun = !lastSuccessfulRun.prNumber

      if (lastSuccessfulRun.prNumber) {
        const [owner, repoName] = job.repo.split("/")
        try {
          const prRes = await fetch(
            `https://api.github.com/repos/${owner}/${repoName}/pulls/${lastSuccessfulRun.prNumber}`,
            {
              headers: {
                Authorization: `Bearer ${account!.access_token}`,
                Accept: "application/vnd.github.v3+json",
              },
            }
          )

          if (prRes.ok) {
            const prData = await prRes.json()
            // Continue from this run if PR is open or merged (not closed/rejected)
            shouldContinueFromRun = prData.state === "open" || prData.merged === true
          }
        } catch (err) {
          console.error(`[agent-lifecycle] Failed to check PR state:`, err)
          // On error, fall back to base branch (safer default)
        }
      }

      if (shouldContinueFromRun) {
        effectiveBaseBranch = lastSuccessfulRun.branch
      }
    }
  }

  // Codex ChatGPT subscription — the user's own, or the shared pool's donor.
  // This ALWAYS strips the stored CODEX_CREDENTIALS blob (which carries the
  // user's real refresh token) and only then re-adds a freshly rendered
  // auth.json when a subscription applies to this run. See
  // applyCodexSubscription for why the strip must be unconditional. Done
  // before planning the run's secrets, which go by the final credentials.
  // Throws SharedCodexUnavailableError (propagated like
  // SharedClaudeCredentialsUnavailableError above) when the pool is
  // configured but currently unusable — the caller fails the run rather than
  // starting Codex with no credential at all.
  credentials = (
    await applyCodexCredentials(credentials, job.userId, job.agent, job.model)
  ).credentials

  // Resolved before the sandbox exists so the run's secrets can be mounted
  // at creation (see lib/server/turn-secrets).
  const turnSecrets = await ensureTurnSecrets(daytona, planTurnSecrets({
    userId: job.userId,
    agent: job.agent as Agent,
    model: job.model ?? undefined,
    credentials,
    endpoints: customEndpoints,
    claudeToken,
  }))

  // 5. Create fresh sandbox. createSandboxForChat detects NEW_REPOSITORY and
  //    skips the clone path, so we don't need the GitHub token in that case.
  const branch = `scheduled/${job.id}/${format(new Date(), "yyyyMMdd-HHmmss")}`
  const { sandbox, sandboxId, previewUrlPattern } = await createSandboxForChat({
    daytona,
    repo: job.repo,
    baseBranch: effectiveBaseBranch,
    newBranch: branch,
    githubToken: account?.access_token ?? undefined,
    userId: job.userId,
    turnSecrets,
  })

  // 6. Update chat with sandbox info
  await prisma.chat.update({
    where: { id: chat.id },
    data: {
      sandboxId,
      branch,
      previewUrlPattern,
    },
  })

  // 7. Create background session
  const repoPath = `${PATHS.SANDBOX_HOME}/project`
  const backgroundSessionId = claudeToken ? randomUUID() : undefined
  let env = getEnvForModel(job.model ?? undefined, job.agent as Agent, credentials, customEndpoints)
  if (backgroundSessionId && claudeToken) {
    env = buildSharedClaudeEnv(env, { userId: job.userId, chatId: chat.id, backgroundSessionId, source: claudeToken.source })
  }
  // The secrets were mounted at creation (this confirms it without a
  // remount), and the agent is handed their placeholders instead of the
  // keys. No detach needed: the sandbox is deleted when the run ends.
  await mountTurnSecrets(daytona, sandbox, turnSecrets)
  applyTurnSecretsToEnv(env, turnSecrets)

  // Load job-scoped MCP servers. The loader marks rows with status="error" and
  // a descriptive lastError if the GitHub App is gone or any other auth issue
  // is found — best-effort, so the run proceeds without that MCP server rather
  // than failing the whole job. Failure to load shouldn't tank the turn.
  let mcpServers: Awaited<ReturnType<typeof loadMcpConnections>> = []
  try {
    mcpServers = await loadMcpConnections({ kind: "job", id: job.id })
  } catch (err) {
    console.error(`[agent-lifecycle] loadMcpConnections failed for ${job.id}:`, err)
  }

  const bgSession = await createBackgroundAgentSession(sandbox, {
    backgroundSessionId,
    repoPath,
    previewUrlPattern: previewUrlPattern ?? undefined,
    agent: job.agent as Agent,
    model: resolveCliModel(job.model ?? undefined, customEndpoints),
    env: Object.keys(env).length > 0 ? env : undefined,
    mcpServers,
  })

  // 8. Build the prompt (augment with trigger context for webhook-triggered runs)
  let finalPrompt = job.prompt

  // Repo-less continueFromLastRun: there's no remote branch to carry forward,
  // so include the previous run's final assistant message as prompt context.
  if (job.continueFromLastRun && isRepoLess) {
    const lastRun = await prisma.scheduledJobRun.findFirst({
      where: {
        jobId: job.id,
        status: "completed",
        chatId: { not: null },
        id: { not: run.id },
      },
      orderBy: { completedAt: "desc" },
      select: { chatId: true },
    })

    if (lastRun?.chatId) {
      const lastAssistantMessage = await prisma.message.findFirst({
        where: { chatId: lastRun.chatId, role: "assistant" },
        orderBy: { timestamp: "desc" },
        select: { content: true },
      })

      if (lastAssistantMessage?.content?.trim()) {
        finalPrompt = [
          `## Context from previous run`,
          ``,
          lastAssistantMessage.content.trim(),
          ``,
          `---`,
          ``,
          job.prompt,
        ].join("\n")
      }
    }
  }

  // Generic incoming webhook: any external app (Jira, Slack, Linear, curl).
  // We don't know the shape of the payload, so we hand it to the agent as a
  // fenced JSON block plus the captured event-type header, if any.
  if (run.triggerContext && job.triggerType === "incoming") {
    const ctx = run.triggerContext as {
      source?: string
      receivedAt?: string
      headers?: Record<string, string>
      payload?: unknown
    }

    const eventType =
      ctx.headers?.["x-github-event"] ??
      ctx.headers?.["x-gitlab-event"] ??
      ctx.headers?.["x-event-key"] ??
      null
    const userAgent = ctx.headers?.["user-agent"] ?? null

    // JSON.stringify won't throw on cyclic structures coming from Prisma's
    // JSONB column (it's already serialized), so this is safe.
    let payloadJson = "{}"
    try {
      payloadJson = JSON.stringify(ctx.payload ?? {}, null, 2)
    } catch {
      payloadJson = String(ctx.payload)
    }

    finalPrompt = [
      `## Incoming Webhook Event`,
      ``,
      `An external service triggered this agent run.`,
      eventType ? `- **Event**: ${eventType}` : null,
      userAgent ? `- **Source**: ${userAgent}` : null,
      ctx.receivedAt ? `- **Received at**: ${ctx.receivedAt}` : null,
      ``,
      `### Payload`,
      ``,
      "```json",
      payloadJson,
      "```",
      ``,
      `---`,
      ``,
      job.prompt,
    ].filter(Boolean).join("\n")
  }

  // 9. Create user message for the prompt
  const userMessageId = randomUUID()
  const assistantMessageId = randomUUID()
  const timestamp = BigInt(Date.now())

  // Stamp the credential pool/provider so the run finalizer can attribute token
  // usage. Resolve from DB-stored creds only (env keys read as shared).
  const storedUser = await prisma.user.findUnique({
    where: { id: job.userId },
    select: { credentials: true },
  })
  const poolSecret = poolSecretOf(turnSecrets)
  const usageMeta = buildUsageMeta(
    job.agent as Agent,
    decryptUserCredentials(storedUser?.credentials as Record<string, unknown> | null),
    job.model ?? undefined,
    poolSecret ? toSecretMarker(poolSecret) : credentials.OPENCODE_API_KEY
  )

  await prisma.message.createMany({
    data: [
      {
        id: userMessageId,
        chatId: chat.id,
        role: "user",
        content: finalPrompt,
        timestamp,
        agent: job.agent,
        model: job.model,
      },
      {
        id: assistantMessageId,
        chatId: chat.id,
        role: "assistant",
        content: "",
        timestamp: timestamp + BigInt(1),
        agent: job.agent,
        model: job.model,
        metadata: { usage: usageMeta } as unknown as Prisma.InputJsonValue,
      },
    ],
  })

  // 10. Update chat with background session info
  await prisma.chat.update({
    where: { id: chat.id },
    data: { backgroundSessionId: bgSession.backgroundSessionId, activeAssistantMessageId: assistantMessageId },
  })

  // 11. Start the agent
  await bgSession.start(finalPrompt)

  // 12. Store session info for monitoring
  await prisma.scheduledJobRun.update({
    where: { id: run.id },
    data: {
      sandboxId,
      backgroundSessionId: bgSession.backgroundSessionId,
      branch,
      baseBranch: effectiveBaseBranch,
    },
  })
}

// =============================================================================
// Run Finalization
// =============================================================================

/**
 * Pushes the run's branch to the remote using the job owner's GitHub
 * credentials, if any are on file. Returns the access token on success (so
 * callers that also need to hit the GitHub API, e.g. to open a PR, don't have
 * to look it up again), or null if there's no linked GitHub account.
 */
async function pushScheduledRunBranch(
  job: ScheduledJobRunWithJob["job"],
  sandbox: Sandbox,
  repoPath: string
): Promise<string | null> {
  const account = await prisma.account.findFirst({
    where: { userId: job.userId, provider: "github" },
    select: { access_token: true },
  })

  if (!account?.access_token) return null

  const git = createSandboxGit(sandbox)
  const pushOptions = await getUserPushOptions(job.userId)
  await git.push(repoPath, account.access_token, pushOptions)

  return account.access_token
}

export async function finalizeScheduledRun(
  run: ScheduledJobRunWithJob,
  snapshot: AgentSnapshot,
  daytona: Daytona
) {
  const job = run.job

  // 1. Save messages to linked chat
  if (run.chatId) {
    // Update the assistant message with final content
    const assistantMessage = await prisma.message.findFirst({
      where: { chatId: run.chatId, role: "assistant" },
      orderBy: { timestamp: "desc" },
    })

    if (assistantMessage) {
      try {
        await prisma.message.update({
          where: { id: assistantMessage.id },
          data: {
            content: stripNullBytes(snapshot.content),
            toolCalls:
              snapshot.toolCalls.length > 0
                ? (stripNullBytesDeep(snapshot.toolCalls) as unknown as Prisma.InputJsonValue)
                : undefined,
            contentBlocks:
              snapshot.contentBlocks.length > 0
                ? (stripNullBytesDeep(snapshot.contentBlocks) as unknown as Prisma.InputJsonValue)
                : undefined,
          },
        })
      } catch (err) {
        console.error(`[agent-lifecycle] Failed to persist message for run ${run.id}:`, err)
      }
    }

    // Update chat status. Clears sandboxId too: the sandbox is deleted below
    // (step 6), so leaving the old id in place would let it masquerade as a
    // live sandbox until something else happens to overwrite it.
    await prisma.chat.updateMany({
      where: { id: run.chatId, backgroundSessionId: run.backgroundSessionId },
      data: {
        status: "ready",
        backgroundSessionId: null,
        activeAssistantMessageId: null,
        sandboxId: null,
        sessionId: snapshot.sessionId || undefined,
        lastActiveAt: new Date(),
      },
    })
  }

  // 2. Count commits and maybe create PR
  let commitCount = 0
  let prUrl: string | null = null
  let prNumber: number | null = null
  const isRepoLess = job.repo === NEW_REPOSITORY

  if (run.sandboxId && run.branch) {
    try {
      const sandbox = await daytona.get(run.sandboxId)
      const repoPath = `${PATHS.SANDBOX_HOME}/project`

      // Finalize the agent turn
      if (run.backgroundSessionId) {
        await finalizeTurn(sandbox, run.backgroundSessionId, { repoPath })
      }

      // Meter token/cost usage via tokscale before the sandbox is deleted
      // below (best-effort). Attribution comes from the assistant message
      // stamped at run start.
      if (run.chatId && snapshot.sessionId) {
        const assistantMessage = await prisma.message.findFirst({
          where: { chatId: run.chatId, role: "assistant" },
          orderBy: { timestamp: "desc" },
          select: { id: true, metadata: true },
        })
        await meterAssistantTurn(sandbox, {
          userId: job.userId,
          chatId: run.chatId,
          messageId: assistantMessage?.id ?? null,
          messageMetadata: assistantMessage?.metadata,
          agent: job.agent,
          sessionId: snapshot.sessionId,
        })
      }

      // Repo-less sandboxes have no remote to compare against and nothing to
      // push/PR — just finalize the turn and bail out of the git workflow.
      if (isRepoLess) {
        // fall through to run-record update below
      } else {

      // Count commits on branch vs the base branch this run was created from
      const baseForComparison = run.baseBranch || job.baseBranch
      const countResult = await sandbox.process.executeCommand(
        `cd ${repoPath} && git rev-list --count origin/${baseForComparison}..HEAD 2>/dev/null || echo 0`
      )
      commitCount = parseInt(countResult.result?.trim() || "0", 10)

      // Push and create PR if there are commits
      if (job.autoPR && commitCount > 0) {
        const accessToken = await pushScheduledRunBranch(job, sandbox, repoPath)

        if (accessToken) {
          // Create PR via GitHub API
          const [owner, repoName] = job.repo.split("/")
          const prTitle = `[Scheduled] ${job.name} - ${format(run.startedAt, "MMM d")}`

          const prRes = await fetch(
            `https://api.github.com/repos/${owner}/${repoName}/pulls`,
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: "application/vnd.github.v3+json",
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                title: prTitle,
                head: run.branch,
                base: job.baseBranch,
                body: `Automated run by scheduled job "${job.name}".\n\nCommits: ${commitCount}`,
              }),
            }
          )

          if (prRes.ok) {
            const prData = await prRes.json()
            prUrl = prData.html_url
            prNumber = prData.number
          } else {
            console.error(
              `[agent-lifecycle] Failed to create PR:`,
              await prRes.text()
            )
          }
        }
      } else if (commitCount > 0) {
        // Still push even if not creating PR
        await pushScheduledRunBranch(job, sandbox, repoPath)
      }
      } // end !isRepoLess
    } catch (err) {
      console.error(`[agent-lifecycle] Error finalizing run ${run.id}:`, err)
    }
  }

  // 3. Update run record
  await prisma.scheduledJobRun.update({
    where: { id: run.id },
    data: {
      status: "completed",
      completedAt: new Date(),
      commitCount,
      prUrl,
      prNumber,
    },
  })

  // 4. Reset consecutive failures on success
  await prisma.scheduledJob.update({
    where: { id: run.jobId },
    data: { consecutiveFailures: 0 },
  })

  // Email the owner if they opted in (best-effort, never throws).
  await notifyScheduledRunFinished(run.id)

  // 5. Prune old runs (keep last 50)
  const oldRuns = await prisma.scheduledJobRun.findMany({
    where: { jobId: run.jobId },
    orderBy: { startedAt: "desc" },
    skip: 50,
    select: { id: true, chatId: true },
  })

  if (oldRuns.length > 0) {
    const chatIds = oldRuns.map((r) => r.chatId).filter(Boolean) as string[]
    if (chatIds.length > 0) {
      await prisma.chat.deleteMany({
        where: { id: { in: chatIds } },
      })
    }
    await prisma.scheduledJobRun.deleteMany({
      where: { id: { in: oldRuns.map((r) => r.id) } },
    })
  }

  // 6. Delete sandbox now that run is complete
  if (run.sandboxId) {
    await deleteSandboxQuietly(daytona, run.sandboxId)
  }
}

export async function failScheduledRun(
  run: ScheduledJobRunWithJob | Prisma.ScheduledJobRunGetPayload<{ include: { job: true } }>,
  error: string,
  daytona?: Daytona,
  /**
   * Whether this failure counts toward the job's consecutive-failure budget
   * (3 strikes auto-disables the job). Pass false for failures that say nothing
   * about the job itself — a spent daily balance, which clears at UTC midnight
   * — so a couple of capped days can't silently disable it.
   */
  { countFailure = true }: { countFailure?: boolean } = {},
  /** Agent CLI session id from the snapshot that saw the failure — see
   * _lib/meter-turn for why backgroundSessionId will not do. */
  agentSessionId?: string
) {
  // Bill what the run already spent, before the chat update below clears
  // backgroundSessionId and — worse — before the sandbox is deleted at the end
  // of this function. Once that sandbox is gone there is no tokscale left to
  // ask, so a failed run's tokens are unrecoverable rather than merely late.
  // See _lib/meter-turn.
  if (run.chatId) {
    await meterTurnNow({
      userId: run.job.userId,
      chatId: run.chatId,
      agent: run.job.agent,
      sandboxId: run.sandboxId,
      agentSessionId,
      daytona,
    })
  }

  // Update run status
  await prisma.scheduledJobRun.update({
    where: { id: run.id },
    data: { status: "error", completedAt: new Date(), error },
  })

  // Update linked chat status if exists. Clears sandboxId too: the sandbox
  // is deleted below, so leaving the old id in place would let it masquerade
  // as a live sandbox (see finalizeScheduledRun above for the same fix).
  if (run.chatId) {
    await prisma.chat.updateMany({
      where: { id: run.chatId, backgroundSessionId: run.backgroundSessionId },
      data: {
        status: "error",
        backgroundSessionId: null,
        activeAssistantMessageId: null,
        sandboxId: null,
      },
    })
  }

  // Track consecutive failures, auto-disable after 3
  let autoDisabled = false
  if (countFailure) {
    const job = run.job
    const failures = job.consecutiveFailures + 1
    await prisma.scheduledJob.update({
      where: { id: run.jobId },
      data: {
        consecutiveFailures: failures,
        enabled: failures < 3,
      },
    })
    // Only the failure that flips the job off says so in the email.
    autoDisabled = job.enabled && failures >= 3
  }

  // Email the owner if they opted in (best-effort, never throws).
  await notifyScheduledRunFinished(run.id, { autoDisabled })

  // Delete sandbox now that run is complete
  if (run.sandboxId && daytona) {
    await deleteSandboxQuietly(daytona, run.sandboxId)
  }
}
