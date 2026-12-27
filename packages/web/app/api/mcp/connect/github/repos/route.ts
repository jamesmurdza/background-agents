/**
 * GET /api/mcp/connect/github/repos
 *
 * Repos the user's GitHub App installation can see, for the repo picker in
 * GitHubSettingsDialog. Always uses the installation's unscoped token —
 * listing isn't itself a privileged action, and the picker needs to offer
 * every repo the installation covers, not just ones already selected.
 */
import { NextRequest } from "next/server"
import {
  requireAuth,
  isAuthError,
  internalError,
  serverConfigError,
} from "@/lib/db/api-helpers"
import { createGitHubMcpProvider } from "@background-agents/mcp"
import { findMcpCredential, GITHUB_CREDENTIAL } from "@/lib/mcp/credentials"

function getGitHubConfig() {
  const appId = process.env.GITHUB_APP_ID
  const appSlug = process.env.GITHUB_APP_SLUG
  const privateKey = process.env.GITHUB_APP_PRIVATE_KEY
  if (!appId || !appSlug || !privateKey) return null
  return { appId, appSlug, privateKey }
}

export async function GET(_req: NextRequest): Promise<Response> {
  const auth = await requireAuth()
  if (isAuthError(auth)) return auth

  const config = getGitHubConfig()
  if (!config) return serverConfigError("GITHUB_APP_ID")

  const credential = await findMcpCredential(auth.userId, GITHUB_CREDENTIAL)
  if (!credential?.installationId) {
    return Response.json({ error: "GitHub App not installed for this user" }, { status: 409 })
  }

  try {
    const provider = createGitHubMcpProvider(config)
    const repos = await provider.listInstallationRepos(credential.installationId)
    return Response.json({ repos: repos.map((r) => r.fullName) })
  } catch (error) {
    return internalError(error)
  }
}
