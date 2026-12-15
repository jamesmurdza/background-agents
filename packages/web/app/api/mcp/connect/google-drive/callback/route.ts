/**
 * GET /api/mcp/connect/google-drive/callback
 *
 * Where Google redirects after consent. We check that `state` was issued to
 * the signed-in user (so nobody can link their Drive to someone else's
 * account), exchange the code for a refresh token, store it encrypted along
 * with the scope Google granted (full or read-only), and return a page that
 * closes the popup. A new consent replaces the previous link, which is how a
 * user switches between read-only and full access.
 */

import { NextRequest } from "next/server"
import { encrypt } from "@/lib/db/encryption"
import { requireAuth, isAuthError } from "@/lib/db/api-helpers"
import { GOOGLE_DRIVE_CREDENTIAL, saveMcpCredential } from "@/lib/mcp/credentials"
import { getGoogleDriveProvider, getGoogleDriveRedirectUri } from "@/lib/mcp/google-drive"
import { popupClosingPage } from "@/lib/mcp/popup-page"

function closingPage(opts: { ok: boolean; message: string }): Response {
  return popupClosingPage({ source: "google-drive-oauth", provider: "Google Drive", ...opts })
}

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuth()
  if (isAuthError(auth)) {
    return closingPage({ ok: false, message: "You must be signed in to finish Google Drive setup." })
  }
  const provider = getGoogleDriveProvider()
  if (!provider) {
    return closingPage({ ok: false, message: "Google Drive is not configured on this server." })
  }

  const params = new URL(req.url).searchParams
  const code = params.get("code")
  const state = params.get("state")
  if (params.get("error") || !code || !state) {
    return closingPage({ ok: false, message: "Google access was not granted." })
  }
  if ((await provider.verifyOAuthState(state)) !== auth.userId) {
    return closingPage({ ok: false, message: "This sign-in link expired. Please try again." })
  }

  try {
    const { refreshToken, scope } = await provider.exchangeCodeForGrant(
      code,
      getGoogleDriveRedirectUri()
    )
    // A fresh grant replaces any older one; drop the old cached access token.
    provider.invalidateAccessToken(auth.userId)
    await saveMcpCredential(auth.userId, GOOGLE_DRIVE_CREDENTIAL, {
      refreshTokenEncrypted: encrypt(refreshToken),
      scope,
    })
    return closingPage({ ok: true, message: "Google Drive connected. You can return to the app." })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    console.error(`[google-drive-callback] failed for user ${auth.userId}: ${msg}`)
    return closingPage({ ok: false, message: "Google Drive setup failed. Please try again." })
  }
}
