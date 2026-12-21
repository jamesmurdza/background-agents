/**
 * Users' MCP logins, one McpCredential row per user and provider: "github"
 * (GitHub App installation id), "gmail" / "google-drive" / "google-contacts"
 * (Google refresh token, one grant per service) or a vendor slug from MCP_VENDORS (OAuth
 * tokens, see ./vendors).
 */
import type { Prisma } from "@prisma/client"
import { prisma } from "@/lib/db/prisma"

export const GITHUB_CREDENTIAL = "github"
export const GMAIL_CREDENTIAL = "gmail"
export const GOOGLE_DRIVE_CREDENTIAL = "google-drive"
export const GOOGLE_CONTACTS_CREDENTIAL = "google-contacts"

/** Credentials that share one Google OAuth client (see findOtherGoogleCredential). */
export const GOOGLE_CREDENTIALS = [
  GMAIL_CREDENTIAL,
  GOOGLE_DRIVE_CREDENTIAL,
  GOOGLE_CONTACTS_CREDENTIAL,
] as const

type CredentialData = Omit<
  Prisma.McpCredentialUncheckedCreateInput,
  "id" | "userId" | "provider" | "createdAt" | "updatedAt"
>

export function findMcpCredential(userId: string, provider: string) {
  return prisma.mcpCredential.findUnique({
    where: { userId_provider: { userId, provider } },
  })
}

/** Store the user's credential for a provider, replacing the given fields. */
export function saveMcpCredential(userId: string, provider: string, data: CredentialData) {
  return prisma.mcpCredential.upsert({
    where: { userId_provider: { userId, provider } },
    create: { userId, provider, ...data },
    update: data,
  })
}

export function deleteMcpCredential(userId: string, provider: string) {
  return prisma.mcpCredential.deleteMany({ where: { userId, provider } })
}

/**
 * Another Google service the user still has linked, if any. The Google-backed
 * servers share one OAuth client, and revoking any one token can drop the
 * user's whole grant to it, so disconnect only revokes at Google when this
 * returns null.
 */
export function findOtherGoogleCredential(userId: string, provider: string) {
  return prisma.mcpCredential.findFirst({
    where: {
      userId,
      provider: { in: GOOGLE_CREDENTIALS.filter((p) => p !== provider) },
    },
    select: { provider: true },
  })
}
