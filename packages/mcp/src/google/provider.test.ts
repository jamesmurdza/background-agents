import { describe, expect, it } from "vitest"
import { createGmailMcpProvider } from "../gmail/provider"
import { createGoogleDriveMcpProvider } from "../google-drive/provider"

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
  })
})
