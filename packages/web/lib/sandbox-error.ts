export type SandboxFailureCode = "SANDBOX_STORAGE_LOW" | "SANDBOX_STORAGE_UNKNOWN" |
  "SANDBOX_RECOVERY_REQUIRED" | "SANDBOX_UNRECOVERABLE" | "SANDBOX_UNAVAILABLE" | "SANDBOX_NOT_FOUND"

/** Safe, user-facing sandbox errors carry control hints separately from wording. */
export class SandboxOperationError extends Error {
  constructor(message: string, readonly code: SandboxFailureCode) {
    super(message)
    this.name = "SandboxOperationError"
  }
}

/** Log actionable categories and SDK codes without leaking commands, URLs,
 * response bodies, tokens, or credential objects embedded in SDK errors. */
export function sandboxErrorDetails(error: unknown) {
  const record = error && typeof error === "object" ? error as Record<string, unknown> : {}
  const message = error instanceof Error ? error.message : ""
  const categories: Array<[RegExp, string]> = [
    [/no space|disk|inode|storage|ENOSPC/i, "storage"],
    [/timeout|timed out|deadline/i, "timeout"],
    [/permission|unauthori|forbidden|credential|authenticat/i, "authorization"],
    [/quota|limit|capacity/i, "capacity or quota"],
    [/clone|branch|checkout|git/i, "repository setup"],
    [/database|prisma|transaction|insert|persist/i, "database persistence"],
    [/network|connect|unreachable|ECONN|fetch/i, "network"],
    [/start|recover|state|stop|cancel/i, "sandbox lifecycle"],
  ]
  return {
    name: error instanceof Error && /^[\w.]+$/.test(error.name) ? error.name : "UnknownError",
    category: categories.find(([pattern]) => pattern.test(message))?.[1] ?? "unclassified",
    ...(typeof record.statusCode === "number" ? { statusCode: record.statusCode } : {}),
    ...(typeof record.code === "string" && /^[A-Z][A-Z0-9_]{0,79}$/.test(record.code) ? { code: record.code } : {}),
  }
}
