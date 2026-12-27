/**
 * Per-connection policy for the GitHub MCP server.
 *
 * Unlike Gmail/Drive, we don't host a proxy in front of GitHub's API — the
 * agent talks directly to GitHub's hosted MCP server
 * (api.githubcopilot.com/mcp/) using a GitHub App installation token. So the
 * policy here isn't enforced by inspecting tool calls; it's enforced by
 * GitHub itself, by minting a token *narrowed* to this policy
 * (`repositories` + `permissions` on the installation access token mint —
 * see GitHubMcpProvider.getToken). Whatever this policy doesn't allow, the
 * token literally cannot do, so there's nothing for a wrapper server to
 * double-check.
 *
 * The shape is deliberately small: the App's own installation permissions
 * are fixed to "read admin/checks/code/commit-statuses/metadata" +
 * "read-write issues/PRs" (see the App's permission set), so the only
 * degrees of freedom left per connection are which repos, and whether this
 * connection may use the write half of that issues/PRs grant.
 *
 * Client-safe (zod only): the web UI imports it via
 * `@background-agents/mcp/github/policy`.
 */

import { z } from "zod"

export { GITHUB_MCP_QUALIFIED_NAME } from "./constants"

export const githubToolPolicySchema = z.object({
  /**
   * `owner/repo` entries this connection may touch. Omit (or empty) for
   * every repo the installation can access. Narrowed at token-mint time via
   * the `repositories` param on the installation access token endpoint, so
   * GitHub itself rejects calls outside this list.
   */
  allowedRepos: z.array(z.string().min(1)).optional(),
  /**
   * False (default) requests only `issues: read, pull_requests: read` on the
   * minted token, even though the App itself is granted write. True
   * requests the full write grant. Code/checks/commit-statuses/admin stay
   * read-only always, because the App never has write there.
   */
  allowWrite: z.boolean().optional(),
})

export type GitHubToolPolicy = z.infer<typeof githubToolPolicySchema>

export const GITHUB_POLICY_PRESETS = {
  readOnly: {},
  readWrite: { allowWrite: true },
} satisfies Record<string, GitHubToolPolicy>

/** Chats get a human to catch a bad write; scheduled jobs start read-only. */
export const DEFAULT_GITHUB_POLICY: GitHubToolPolicy = GITHUB_POLICY_PRESETS.readOnly

/**
 * Parse a stored policy. A missing or invalid value falls back to the
 * read-only default rather than failing open.
 */
export function parseGitHubToolPolicy(value: unknown): GitHubToolPolicy {
  if (value == null) return DEFAULT_GITHUB_POLICY
  const parsed = githubToolPolicySchema.safeParse(value)
  if (parsed.success) return parsed.data
  console.warn(
    "[github-mcp] invalid stored tool policy, using read-only default:",
    parsed.error.message
  )
  return DEFAULT_GITHUB_POLICY
}
