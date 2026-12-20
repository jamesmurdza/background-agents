/**
 * Query key factory for TanStack Query
 *
 * Provides type-safe, hierarchical query keys for cache management.
 * Keys are structured for easy invalidation at different granularities.
 */

export const queryKeys = {
  // Chats
  chats: {
    all: ["chats"] as const,
    list: () => [...queryKeys.chats.all, "list"] as const,
    detail: (chatId: string) => [...queryKeys.chats.all, "detail", chatId] as const,
    messages: (chatId: string) => [...queryKeys.chats.detail(chatId), "messages"] as const,
    shared: () => [...queryKeys.chats.all, "shared"] as const,
  },

  // Scheduled jobs
  scheduledJobs: {
    all: ["scheduledJobs"] as const,
    list: () => [...queryKeys.scheduledJobs.all, "list"] as const,
    detail: (jobId: string) => [...queryKeys.scheduledJobs.all, "detail", jobId] as const,
    runs: (jobId: string) => [...queryKeys.scheduledJobs.detail(jobId), "runs"] as const,
  },

  // Settings
  settings: {
    all: ["settings"] as const,
  },

  // GitHub
  github: {
    all: ["github"] as const,
    user: () => [...queryKeys.github.all, "user"] as const,
    repos: () => [...queryKeys.github.all, "repos"] as const,
    branches: (owner: string, repo: string) =>
      [...queryKeys.github.all, "branches", owner, repo] as const,
    compare: (owner: string, repo: string, base: string, head: string) =>
      [...queryKeys.github.all, "compare", owner, repo, base, head] as const,
  },

  // Netlify
  netlify: {
    sites: () => ["netlify", "sites"] as const,
  },

  // Sandbox
  sandbox: {
    all: ["sandbox"] as const,
    storage: (chatId: string, sandboxId: string) => [...queryKeys.sandbox.all, "storage", chatId, sandboxId] as const,
    servers: (sandboxId: string) => [...queryKeys.sandbox.all, "servers", sandboxId] as const,
    files: (sandboxId: string, filePath: string) =>
      [...queryKeys.sandbox.all, "files", sandboxId, filePath] as const,
  },

  // Current user's own data
  user: {
    all: ["user"] as const,
    usage: (range: string, scope: string, dimension: string) =>
      [...queryKeys.user.all, "usage", range, scope, dimension] as const,
  },

  // Admin
  admin: {
    all: ["admin"] as const,
    stats: (range?: string, excludeAdmins?: boolean, metric?: string, pool?: string) =>
      [...queryKeys.admin.all, "stats", range, excludeAdmins, metric, pool] as const,
    usageDistribution: (range?: string, provider?: string, excludeAdmins?: boolean) =>
      [...queryKeys.admin.all, "usageDistribution", range, provider, excludeAdmins] as const,
    activity: (page: number, filters?: {
      action?: string
      userId?: string
      agent?: string
      model?: string
      dateFrom?: string
      dateTo?: string
    }) => [...queryKeys.admin.all, "activity", { page, ...filters }] as const,
    users: (page: number, search?: string, sortField?: string, sortOrder?: string) =>
      [...queryKeys.admin.all, "users", { page, search, sortField, sortOrder }] as const,
    topUsers: (range: string) => [...queryKeys.admin.all, "topUsers", range] as const,
    topups: (range?: string, excludeAdmins?: boolean) =>
      [...queryKeys.admin.all, "topups", range, excludeAdmins] as const,
    ccAuthRuns: () => [...queryKeys.admin.all, "ccAuthRuns"] as const,
    providerPricing: () => [...queryKeys.admin.all, "providerPricing"] as const,
    bonusCredits: () => [...queryKeys.admin.all, "bonusCredits"] as const,
  },
}
