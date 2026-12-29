/**
 * Google Contacts MCP provider — connection tokens + Google access tokens. See
 * ../google/provider.ts for how the agent's token and the Google grant relate.
 */

import { type GoogleMcpConfig, GoogleMcpProvider } from "../google/provider"
import { GOOGLE_CONTACTS_OAUTH_SCOPE } from "./constants"

export type GoogleContactsMcpConfig = GoogleMcpConfig

export function createGoogleContactsMcpProvider(
  config: GoogleContactsMcpConfig
): GoogleContactsMcpProvider {
  return new GoogleContactsMcpProvider(config)
}

export class GoogleContactsMcpProvider extends GoogleMcpProvider {
  constructor(config: GoogleContactsMcpConfig) {
    super(config, {
      scope: GOOGLE_CONTACTS_OAUTH_SCOPE,
      // Distinct from Gmail's and Drive's, so their tokens can't open
      // Contacts (or vice versa) even if signed with the same secret.
      connectionTokenAudience: "google-contacts-mcp",
      oauthStateAudience: "google-contacts-oauth-state",
    })
  }
}
