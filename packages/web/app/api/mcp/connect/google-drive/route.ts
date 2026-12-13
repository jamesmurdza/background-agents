/**
 * /api/mcp/connect/google-drive
 *
 * Manages the user's Google account link for the Google Drive MCP server.
 * This is a separate grant from Gmail's, so linking one never widens what the
 * other can reach. Consent happens on accounts.google.com and finishes in
 * /api/mcp/connect/google-drive/callback.
 *
 * GET    →  is Google Drive linked? + the consent URL the popup should open
 *           if not.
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
import { GOOGLE_DRIVE_MCP_QUALIFIED_NAME } from "@background-agents/mcp"
import {
  deleteMcpCredential,
  findMcpCredential,
  GOOGLE_DRIVE_CREDENTIAL,
} from "@/lib/mcp/credentials"

export async function GET(): Promise<Response> {
  const auth = await requireAuth()
  if (isAuthError(auth)) return auth
  const provider = getGoogleDriveProvider()
  if (!provider) return serverConfigError(GOOGLE_DRIVE_CONFIG_VARS)

  try {
    if (await findMcpCredential(auth.userId, GOOGLE_DRIVE_CREDENTIAL)) {
      return Response.json({ connected: true })
    }
    const state = await provider.signOAuthState(auth.userId)
    return Response.json({
      connected: false,
      authUrl: provider.getAuthUrl(getGoogleDriveRedirectUri(), state),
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
        await provider.revokeToken(decrypt(credential.refreshTokenEncrypted))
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
