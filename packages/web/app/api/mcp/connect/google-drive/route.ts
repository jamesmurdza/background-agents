/**
 * /api/mcp/connect/google-drive
 *
 * Manages the user's Google account link for the Google Drive MCP server.
 * This is a separate grant from Gmail's, so linking one never widens what the
 * other can reach. Consent happens on accounts.google.com and finishes in
 * /api/mcp/connect/google-drive/callback.
 *
 * GET    →  is Google Drive linked, and with which access ("read" or
 *           "full")? Plus consent URLs for both, which the popup opens to
 *           link Drive or to switch an existing link's access.
 * DELETE →  revoke the grant at Google, clear the stored refresh token, and
 *           drop every Google Drive MCP row across the user's chats and jobs.
 */

import { prisma } from "@/lib/db/prisma"
import { decrypt } from "@/lib/db/encryption"
import { requireAuth, isAuthError, internalError, serverConfigError } from "@/lib/db/api-helpers"
import {
  GOOGLE_DRIVE_CONFIG_VARS,
  getGoogleDriveProvider,
  getGoogleDriveRedirectUri,
} from "@/lib/mcp/google-drive"
import {
  GOOGLE_DRIVE_MCP_QUALIFIED_NAME,
  GOOGLE_DRIVE_READONLY_OAUTH_SCOPE,
  isGoogleDriveReadOnlyGrant,
} from "@background-agents/mcp"
import {
  deleteMcpCredential,
  findMcpCredential,
  findOtherGoogleCredential,
  GOOGLE_DRIVE_CREDENTIAL,
} from "@/lib/mcp/credentials"

export async function GET(): Promise<Response> {
  const auth = await requireAuth()
  if (isAuthError(auth)) return auth
  const provider = getGoogleDriveProvider()
  if (!provider) return serverConfigError(GOOGLE_DRIVE_CONFIG_VARS)

  try {
    const credential = await findMcpCredential(auth.userId, GOOGLE_DRIVE_CREDENTIAL)
    const state = await provider.signOAuthState(auth.userId)
    const redirectUri = getGoogleDriveRedirectUri()
    return Response.json({
      connected: !!credential,
      access: credential
        ? isGoogleDriveReadOnlyGrant(credential.scope) ? "read" : "full"
        : undefined,
      authUrl: provider.getAuthUrl(redirectUri, state),
      readOnlyAuthUrl: provider.getAuthUrl(redirectUri, state, GOOGLE_DRIVE_READONLY_OAUTH_SCOPE),
    })
  } catch (error) {
    return internalError(error)
  }
}

export async function DELETE(): Promise<Response> {
  const auth = await requireAuth()
  if (isAuthError(auth)) return auth
  const provider = getGoogleDriveProvider()
  if (!provider) return serverConfigError(GOOGLE_DRIVE_CONFIG_VARS)

  const { userId } = auth
  try {
    const credential = await findMcpCredential(userId, GOOGLE_DRIVE_CREDENTIAL)
    if (credential?.refreshTokenEncrypted) {
      try {
        // Gmail, Drive and Contacts share one Google OAuth client, and
        // revoking a token can drop the user's whole grant to it, the others'
        // included. While another is still linked, only forget our copy below.
        const sibling = await findOtherGoogleCredential(userId, GOOGLE_DRIVE_CREDENTIAL)
        if (sibling) {
          console.info(`[google-drive-connect] ${sibling.provider} still linked; skipping Google revoke`)
        } else {
          await provider.revokeToken(decrypt(credential.refreshTokenEncrypted))
        }
      } catch (err) {
        // The grant may already be revoked on Google's side; clearing our copy
        // below still cuts off access, so continue.
        console.warn("[google-drive-connect] Google token revoke failed:", err)
      }
      provider.invalidateAccessToken(userId)
    }

    await deleteMcpCredential(userId, GOOGLE_DRIVE_CREDENTIAL)
    await prisma.mcpServerConnection.deleteMany({
      where: {
        qualifiedName: GOOGLE_DRIVE_MCP_QUALIFIED_NAME,
        OR: [{ chat: { userId } }, { scheduledJob: { userId } }],
      },
    })
    return Response.json({ disconnected: true })
  } catch (error) {
    return internalError(error)
  }
}
