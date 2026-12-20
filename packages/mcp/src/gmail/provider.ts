/**
 * Gmail MCP provider — connection tokens + Google access tokens. See
 * ../google/provider.ts for how the agent's token and the Google grant relate.
 */

import { type GoogleMcpConfig, GoogleMcpProvider } from "../google/provider"
import { GMAIL_OAUTH_SCOPE } from "./constants"

export type GmailMcpConfig = GoogleMcpConfig

export function createGmailMcpProvider(config: GmailMcpConfig): GmailMcpProvider {
  return new GmailMcpProvider(config)
}

export class GmailMcpProvider extends GoogleMcpProvider {
  constructor(config: GmailMcpConfig) {
    super(config, {
      scope: GMAIL_OAUTH_SCOPE,
      connectionTokenAudience: "gmail-mcp",
      oauthStateAudience: "gmail-oauth-state",
    })
  }
}
