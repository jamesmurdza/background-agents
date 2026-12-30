/**
 * Git error types for @background-agents/sandbox-git
 */

/**
 * Base error for git operations
 */
export class GitError extends Error {
  constructor(
    message: string,
    public readonly command: string,
    public readonly exitCode: number,
    public readonly output: string
  ) {
    super(message)
    this.name = "GitError"
  }
}

/**
 * Authentication failed (invalid token, expired, no access)
 */
export class GitAuthError extends GitError {
  constructor(command: string, output: string) {
    super("Git authentication failed", command, 128, output)
    this.name = "GitAuthError"
  }
}

/**
 * Repository not found or no access
 */
export class GitNotFoundError extends GitError {
  constructor(command: string, output: string) {
    super("Repository not found", command, 128, output)
    this.name = "GitNotFoundError"
  }
}

/**
 * Check if output indicates an auth error
 */
export function isAuthError(output: string): boolean {
  const lower = output.toLowerCase()
  return (
    lower.includes("authentication failed") ||
    lower.includes("could not read username") ||
    lower.includes("invalid credentials") ||
    lower.includes("401") ||
    lower.includes("403")
  )
}

/**
 * Check if output indicates repo not found
 */
export function isNotFoundError(output: string): boolean {
  const lower = output.toLowerCase()
  return (
    lower.includes("repository not found") ||
    lower.includes("does not exist") ||
    lower.includes("404")
  )
}

/**
 * Check if output indicates a push was rejected because the remote has
 * genuinely diverged (non-fast-forward). Retrying the identical push can't
 * fix this — it needs an actual merge/rebase or an explicit force-push —
 * so callers use this to decide what NOT to retry automatically.
 */
export function isNonFastForwardError(output: string): boolean {
  const lower = output.toLowerCase()
  return (
    lower.includes("[rejected]") ||
    lower.includes("non-fast-forward") ||
    lower.includes("fetch first") ||
    lower.includes("stale info") ||
    lower.includes("updates were rejected")
  )
}

/**
 * Check if output indicates GitHub rejected the push because the OAuth
 * token lacks the `workflow` scope (required to create/update files under
 * `.github/workflows/`). Retrying or force-pushing can't fix this — the
 * user has to reauthorize GitHub to mint a token with the broader scope.
 */
export function isWorkflowScopeError(output: string): boolean {
  const lower = output.toLowerCase()
  return (
    lower.includes("workflow` scope") ||
    lower.includes("without the `workflow` scope") ||
    (lower.includes("oauth app") && lower.includes("workflow"))
  )
}

/**
 * Create appropriate error from git command failure
 */
export function createGitError(
  command: string,
  exitCode: number,
  output: string
): GitError {
  if (isAuthError(output)) {
    return new GitAuthError(command, output)
  }
  if (isNotFoundError(output)) {
    return new GitNotFoundError(command, output)
  }
  return new GitError(`Git command failed: ${output}`, command, exitCode, output)
}
