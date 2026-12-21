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
 * The requested branch ref doesn't exist on the remote (e.g. `git fetch
 * origin +refs/heads/<branch>:...` when `<branch>` was never pushed).
 * Distinct from GitNotFoundError (whole repo missing/inaccessible) — callers
 * restoring an existing branch rely on this distinction to tell "branch
 * genuinely never existed, fall back to a fresh one" apart from "fetch
 * failed for some other reason, don't silently build on a stale base" (see
 * createSandboxForChat in packages/web/lib/sandbox.ts).
 */
export class GitRefNotFoundError extends GitError {
  constructor(command: string, output: string) {
    super("Remote ref not found", command, 128, output)
    this.name = "GitRefNotFoundError"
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
 * Check if output indicates the requested branch ref doesn't exist on the
 * remote (as opposed to the whole repo being missing/inaccessible, or some
 * other transient failure).
 */
export function isRefNotFoundError(output: string): boolean {
  const lower = output.toLowerCase()
  return (
    lower.includes("couldn't find remote ref") ||
    lower.includes("couldn't find remote branch")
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
  if (isRefNotFoundError(output)) {
    return new GitRefNotFoundError(command, output)
  }
  return new GitError(`Git command failed: ${output}`, command, exitCode, output)
}
