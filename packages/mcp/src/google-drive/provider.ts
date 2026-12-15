/**
 * Google Drive MCP provider — connection tokens + Google access tokens. See
 * ../google/provider.ts for how the agent's token and the Google grant relate.
 */

import { type GoogleMcpConfig, GoogleMcpProvider } from "../google/provider"
import { GOOGLE_DRIVE_OAUTH_SCOPE } from "./constants"

export type GoogleDriveMcpConfig = GoogleMcpConfig

export function createGoogleDriveMcpProvider(
  config: GoogleDriveMcpConfig
): GoogleDriveMcpProvider {
  return new GoogleDriveMcpProvider(config)
}

export class GoogleDriveMcpProvider extends GoogleMcpProvider {
  constructor(config: GoogleDriveMcpConfig) {
    super(config, {
      scope: GOOGLE_DRIVE_OAUTH_SCOPE,
      // Distinct from Gmail's, so a Gmail token can't open Drive (or vice
      // versa) even if both are signed with the same secret.
      connectionTokenAudience: "google-drive-mcp",
      oauthStateAudience: "google-drive-oauth-state",
    })
  }
}
