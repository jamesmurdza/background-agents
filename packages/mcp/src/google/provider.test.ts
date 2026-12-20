import { describe, expect, it, vi } from "vitest"
import { createGmailMcpProvider } from "../gmail/provider"
import { createGoogleDriveMcpProvider } from "../google-drive/provider"
import {
  GOOGLE_DRIVE_OAUTH_SCOPE,
  GOOGLE_DRIVE_READONLY_OAUTH_SCOPE,
  isGoogleDriveReadOnlyGrant,
} from "../google-drive/constants"

const config = { clientId: "id", clientSecret: "secret", jwtSecret: "a-shared-jwt-secret" }

describe("Google MCP providers", () => {
  it("round-trips connection tokens and OAuth state", async () => {
    const drive = createGoogleDriveMcpProvider(config)
    await expect(drive.verifyConnectionToken(await drive.signConnectionToken("row-1"))).resolves.toBe("row-1")
    await expect(drive.verifyOAuthState(await drive.signOAuthState("user-1"))).resolves.toBe("user-1")
  })

  it("doesn't accept another service's tokens, even with the same secret", async () => {
    const gmail = createGmailMcpProvider(config)
    const drive = createGoogleDriveMcpProvider(config)

    await expect(drive.verifyConnectionToken(await gmail.signConnectionToken("row-1"))).resolves.toBeNull()
    await expect(gmail.verifyConnectionToken(await drive.signConnectionToken("row-1"))).resolves.toBeNull()
    await expect(drive.verifyOAuthState(await gmail.signOAuthState("user-1"))).resolves.toBeNull()
    await expect(drive.verifyConnectionToken(await drive.signOAuthState("user-1"))).resolves.toBeNull()
  })

  it("asks Google for the service's own scope", () => {
    const scope = (url: string) => new URL(url).searchParams.get("scope")
    expect(scope(createGmailMcpProvider(config).getAuthUrl("https://x/cb", "s"))).toBe(
      "https://www.googleapis.com/auth/gmail.modify"
    )
    expect(scope(createGoogleDriveMcpProvider(config).getAuthUrl("https://x/cb", "s"))).toBe(
      "https://www.googleapis.com/auth/drive"
    )
    const drive = createGoogleDriveMcpProvider(config)
    expect(scope(drive.getAuthUrl("https://x/cb", "s", GOOGLE_DRIVE_READONLY_OAUTH_SCOPE))).toBe(
      GOOGLE_DRIVE_READONLY_OAUTH_SCOPE
    )
  })

  it("binds transfer tokens to a connection and operation, isolates audiences, and expires them", async () => {
    const drive = createGoogleDriveMcpProvider(config)
    const transfer = { operation: "download", fileId: "scan" } as const
    const token = await drive.signTransferToken("row-1", transfer)
    await expect(drive.verifyTransferToken(token)).resolves.toEqual({ connectionId: "row-1", transfer })
    await expect(drive.verifyConnectionToken(token)).resolves.toBeNull()
    await expect(drive.verifyTransferToken(await drive.signConnectionToken("row-1"))).resolves.toBeNull()
    await expect(drive.verifyTransferToken(await drive.signOAuthState("user-1"))).resolves.toBeNull()
    await expect(drive.verifyTransferToken(`${token}changed`)).resolves.toBeNull()
    vi.useFakeTimers()
    try {
      vi.setSystemTime(Date.now() + 301_000)
      await expect(drive.verifyTransferToken(token)).resolves.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it("tells a read-only Drive grant from a full one", () => {
    expect(isGoogleDriveReadOnlyGrant(GOOGLE_DRIVE_READONLY_OAUTH_SCOPE)).toBe(true)
    expect(isGoogleDriveReadOnlyGrant(`openid ${GOOGLE_DRIVE_OAUTH_SCOPE}`)).toBe(false)
    // Grants from before read-only existed were always full.
    expect(isGoogleDriveReadOnlyGrant(null)).toBe(false)
  })
})
