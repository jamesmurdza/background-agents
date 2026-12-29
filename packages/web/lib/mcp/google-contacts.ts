/**
 * Shared Google Contacts MCP provider for the web app: signs/verifies the
 * connection tokens agents use and refreshes Google access tokens. Returns
 * null when the Google OAuth env vars aren't configured.
 */
import {
  createGoogleContactsMcpProvider,
  type GoogleContactsMcpProvider,
} from "@background-agents/mcp"

let googleContactsProvider: GoogleContactsMcpProvider | null = null

/** For serverConfigError when getGoogleContactsProvider() returns null. */
export const GOOGLE_CONTACTS_CONFIG_VARS =
  "GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET/GOOGLE_CONTACTS_MCP_JWT_SECRET"

export function getGoogleContactsProvider(): GoogleContactsMcpProvider | null {
  if (googleContactsProvider) return googleContactsProvider

  const clientId = process.env.GOOGLE_CLIENT_ID
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET
  const jwtSecret = process.env.GOOGLE_CONTACTS_MCP_JWT_SECRET

  if (!clientId || !clientSecret || !jwtSecret) {
    return null
  }

  googleContactsProvider = createGoogleContactsMcpProvider({ clientId, clientSecret, jwtSecret })
  return googleContactsProvider
}

function appBaseUrl(): string {
  return (process.env.NEXTAUTH_URL ?? "http://localhost:4000").replace(/\/$/, "")
}

/** Must match an authorized redirect URI on the Google OAuth client. */
export function getGoogleContactsRedirectUri(): string {
  return `${appBaseUrl()}/api/mcp/connect/google-contacts/callback`
}

/**
 * Where agents reach our Google Contacts MCP server. Agents run in remote
 * sandboxes that can't reach localhost, so local dev sets
 * GOOGLE_CONTACTS_MCP_BASE_URL to a tunnel.
 */
export function getGoogleContactsMcpUrl(): string {
  const base =
    process.env.GOOGLE_CONTACTS_MCP_BASE_URL?.replace(/\/$/, "") ?? appBaseUrl()
  return `${base}/api/mcp/google-contacts`
}
