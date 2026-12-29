/**
 * /api/mcp/connect/google-contacts
 *
 * Manages the user's Google account link for the Google Contacts MCP server.
 * This is a separate grant from Gmail's and Drive's, so linking one never
 * widens what the others can reach. Consent happens on accounts.google.com
 * and finishes in /api/mcp/connect/google-contacts/callback.
 *
 * GET    →  is a Google account linked? + the consent URL the popup should
 *           open if not.
 * DELETE →  revoke the grant at Google, clear the stored refresh token, and
 *           drop every Google Contacts MCP row across the user's chats and jobs.
 */

import { prisma } from "@/lib/db/prisma"
import { decrypt } from "@/lib/db/encryption"
import { requireAuth, isAuthError, internalError, serverConfigError } from "@/lib/db/api-helpers"
import {
  GOOGLE_CONTACTS_CONFIG_VARS,
  getGoogleContactsProvider,
  getGoogleContactsRedirectUri,
} from "@/lib/mcp/google-contacts"
import { GOOGLE_CONTACTS_MCP_QUALIFIED_NAME } from "@background-agents/mcp"
import {
  deleteMcpCredential,
  findMcpCredential,
  findOtherGoogleCredential,
  GOOGLE_CONTACTS_CREDENTIAL,
} from "@/lib/mcp/credentials"

export async function GET(): Promise<Response> {
  const auth = await requireAuth()
  if (isAuthError(auth)) return auth
  const provider = getGoogleContactsProvider()
  if (!provider) return serverConfigError(GOOGLE_CONTACTS_CONFIG_VARS)

  try {
    if (await findMcpCredential(auth.userId, GOOGLE_CONTACTS_CREDENTIAL)) {
      return Response.json({ connected: true })
    }
    const state = await provider.signOAuthState(auth.userId)
    return Response.json({
      connected: false,
      authUrl: provider.getAuthUrl(getGoogleContactsRedirectUri(), state),
    })
  } catch (error) {
    return internalError(error)
  }
}

export async function DELETE(): Promise<Response> {
  const auth = await requireAuth()
  if (isAuthError(auth)) return auth
  const provider = getGoogleContactsProvider()
  if (!provider) return serverConfigError(GOOGLE_CONTACTS_CONFIG_VARS)

  const { userId } = auth
  try {
    const credential = await findMcpCredential(userId, GOOGLE_CONTACTS_CREDENTIAL)
    if (credential?.refreshTokenEncrypted) {
      try {
        // Gmail, Drive and Contacts share one Google OAuth client, and
        // revoking a token can drop the user's whole grant to it, the others'
        // included. While another is still linked, only forget our copy below.
        const sibling = await findOtherGoogleCredential(userId, GOOGLE_CONTACTS_CREDENTIAL)
        if (sibling) {
          console.info(`[google-contacts-connect] ${sibling.provider} still linked; skipping Google revoke`)
        } else {
          await provider.revokeToken(decrypt(credential.refreshTokenEncrypted))
        }
      } catch (err) {
        // The grant may already be revoked on Google's side; clearing our copy
        // below still cuts off access, so continue.
        console.warn("[google-contacts-connect] Google token revoke failed:", err)
      }
      provider.invalidateAccessToken(userId)
    }

    await deleteMcpCredential(userId, GOOGLE_CONTACTS_CREDENTIAL)
    await prisma.mcpServerConnection.deleteMany({
      where: {
        qualifiedName: GOOGLE_CONTACTS_MCP_QUALIFIED_NAME,
        OR: [{ chat: { userId } }, { scheduledJob: { userId } }],
      },
    })
    return Response.json({ disconnected: true })
  } catch (error) {
    return internalError(error)
  }
}
