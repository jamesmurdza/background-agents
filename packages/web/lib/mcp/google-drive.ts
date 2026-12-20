/**
 * Shared Google Drive MCP provider for the web app: signs/verifies the
 * connection tokens agents use and refreshes Google access tokens. Returns
 * null when the Google OAuth env vars aren't configured.
 */
import {
  createGoogleDriveMcpProvider,
  type GoogleDriveMcpProvider,
} from "@background-agents/mcp"

let googleDriveProvider: GoogleDriveMcpProvider | null = null

/** For serverConfigError when getGoogleDriveProvider() returns null. */
export const GOOGLE_DRIVE_CONFIG_VARS =
  "GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET/GOOGLE_DRIVE_MCP_JWT_SECRET"

export function getGoogleDriveProvider(): GoogleDriveMcpProvider | null {
  if (googleDriveProvider) return googleDriveProvider

  const clientId = process.env.GOOGLE_CLIENT_ID
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET
  const jwtSecret = process.env.GOOGLE_DRIVE_MCP_JWT_SECRET

  if (!clientId || !clientSecret || !jwtSecret) {
    return null
  }

  googleDriveProvider = createGoogleDriveMcpProvider({ clientId, clientSecret, jwtSecret })
  return googleDriveProvider
}

function appBaseUrl(): string {
  return (process.env.NEXTAUTH_URL ?? "http://localhost:4000").replace(/\/$/, "")
}

/** Must match an authorized redirect URI on the Google OAuth client. */
export function getGoogleDriveRedirectUri(): string {
  return `${appBaseUrl()}/api/mcp/connect/google-drive/callback`
}

/**
 * Where agents reach our Google Drive MCP server. Agents run in remote
 * sandboxes that can't reach localhost, so local dev sets
 * GOOGLE_DRIVE_MCP_BASE_URL to a tunnel.
 */
export function getGoogleDriveMcpUrl(): string {
  const base = process.env.GOOGLE_DRIVE_MCP_BASE_URL?.replace(/\/$/, "") ?? appBaseUrl()
  return `${base}/api/mcp/google-drive`
}
