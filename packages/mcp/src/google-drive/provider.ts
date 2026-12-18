/**
 * Google Drive MCP provider — connection tokens + Google access tokens. See
 * ../google/provider.ts for how the agent's token and the Google grant relate.
 */

import { type GoogleMcpConfig, GoogleMcpProvider } from "../google/provider"
import { GOOGLE_DRIVE_OAUTH_SCOPE } from "./constants"
import { SignJWT, jwtVerify } from "jose"
import { DRIVE_TRANSFER_TTL_SECONDS, driveTransferSchema, type GoogleDriveTransfer } from "./transfer"

export type GoogleDriveMcpConfig = GoogleMcpConfig

export function createGoogleDriveMcpProvider(
  config: GoogleDriveMcpConfig
): GoogleDriveMcpProvider {
  return new GoogleDriveMcpProvider(config)
}

export class GoogleDriveMcpProvider extends GoogleMcpProvider {
  private readonly transferSecret: Uint8Array

  constructor(config: GoogleDriveMcpConfig) {
    super(config, {
      scope: GOOGLE_DRIVE_OAUTH_SCOPE,
      // Distinct from Gmail's, so a Gmail token can't open Drive (or vice
      // versa) even if both are signed with the same secret.
      connectionTokenAudience: "google-drive-mcp",
      oauthStateAudience: "google-drive-oauth-state",
    })
    this.transferSecret = new TextEncoder().encode(config.jwtSecret)
  }

  /** A short-lived capability for exactly one transfer, never a Google credential. */
  signTransferToken(connectionId: string, transfer: GoogleDriveTransfer): Promise<string> {
    return new SignJWT({ transfer: driveTransferSchema.parse(transfer) })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(connectionId)
      .setAudience("google-drive-transfer")
      .setIssuedAt()
      .setExpirationTime(`${DRIVE_TRANSFER_TTL_SECONDS}s`)
      .sign(this.transferSecret)
  }

  async verifyTransferToken(token: string): Promise<{
    connectionId: string
    transfer: GoogleDriveTransfer
  } | null> {
    try {
      const { payload } = await jwtVerify(token, this.transferSecret, {
        audience: "google-drive-transfer", algorithms: ["HS256"],
      })
      const parsed = driveTransferSchema.safeParse(payload.transfer)
      return payload.sub && parsed.success
        ? { connectionId: payload.sub, transfer: parsed.data }
        : null
    } catch {
      // Invalid or expired capabilities are expected; the caller returns unauthorized.
      return null
    }
  }
}
