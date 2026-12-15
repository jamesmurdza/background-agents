/**
 * Shared base for MCP servers we host in front of a Google API (Gmail, Google
 * Drive): connection tokens + Google OAuth + cached access tokens.
 *
 * The agent gets a short-lived JWT naming its McpServerConnection row, signed
 * with our own secret. Our MCP server verifies it, looks up the row's policy
 * and the owner's Google refresh token, and only then talks to Google. The
 * agent never sees a Google credential, so it can't bypass the policy by
 * calling the Google API directly.
 */

import { SignJWT, jwtVerify } from "jose"

export interface GoogleMcpConfig {
  /** Google OAuth client ID. */
  clientId: string
  /** Google OAuth client secret. */
  clientSecret: string
  /** HMAC secret for agent connection tokens and OAuth `state`. */
  jwtSecret: string
}

/** What differs between the Google-backed servers. */
export interface GoogleMcpService {
  /** OAuth scope requested at consent. */
  scope: string
  /** JWT audience of agent connection tokens. */
  connectionTokenAudience: string
  /** JWT audience of the OAuth `state`. */
  oauthStateAudience: string
}

interface AccessToken {
  token: string
  /** ms-epoch when Google will reject this token. */
  expiresAt: number
}

/** Matches the GitHub provider: refresh 5 minutes before expiry. */
const REFRESH_BEFORE_MS = 5 * 60 * 1000

/** Connection tokens are minted per agent turn; an hour covers a long turn. */
const CONNECTION_TOKEN_TTL = "1h"
/** OAuth `state` binds the Google callback to the user who started it. */
const OAUTH_STATE_TTL = "10m"

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"

export class GoogleMcpProvider {
  private readonly config: GoogleMcpConfig
  private readonly service: GoogleMcpService
  private readonly secret: Uint8Array
  private readonly accessTokenCache = new Map<string, AccessToken>()

  constructor(config: GoogleMcpConfig, service: GoogleMcpService) {
    this.config = config
    this.service = service
    this.secret = new TextEncoder().encode(config.jwtSecret)
  }

  /** Sign the bearer token the agent uses to call our MCP server. */
  signConnectionToken(connectionId: string): Promise<string> {
    return this.sign(connectionId, this.service.connectionTokenAudience, CONNECTION_TOKEN_TTL)
  }

  /** Returns the connection id, or null if the token is invalid or expired. */
  verifyConnectionToken(token: string): Promise<string | null> {
    return this.verify(token, this.service.connectionTokenAudience)
  }

  /** Sign the OAuth `state` for the user starting the Google consent flow. */
  signOAuthState(userId: string): Promise<string> {
    return this.sign(userId, this.service.oauthStateAudience, OAUTH_STATE_TTL)
  }

  /** Returns the user id the state was issued to, or null if invalid. */
  verifyOAuthState(state: string): Promise<string | null> {
    return this.verify(state, this.service.oauthStateAudience)
  }

  /**
   * Google consent URL. `prompt=consent` makes Google return a refresh token
   * even when the user has granted access before. `scope` overrides the
   * service's default, e.g. to ask for a narrower read-only scope.
   */
  getAuthUrl(redirectUri: string, state: string, scope: string = this.service.scope): string {
    const params = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope,
      access_type: "offline",
      prompt: "consent",
      state,
    })
    return `https://accounts.google.com/o/oauth2/v2/auth?${params}`
  }

  /** Exchange the callback's authorization code for a refresh token. */
  async exchangeCode(code: string, redirectUri: string): Promise<string> {
    return (await this.exchangeCodeForGrant(code, redirectUri)).refreshToken
  }

  /**
   * Like exchangeCode, plus the space-separated scopes Google actually
   * granted, which can be narrower than the default (see getAuthUrl).
   */
  async exchangeCodeForGrant(
    code: string,
    redirectUri: string
  ): Promise<{ refreshToken: string; scope: string }> {
    const data = await this.requestToken({
      code,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    })
    if (!data.refresh_token) {
      throw new Error("Google did not return a refresh token")
    }
    return { refreshToken: data.refresh_token, scope: data.scope ?? this.service.scope }
  }

  /** Revoke the grant at Google (best-effort cleanup on disconnect). */
  async revokeToken(refreshToken: string): Promise<void> {
    const res = await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      body: new URLSearchParams({ token: refreshToken }),
    })
    if (!res.ok) {
      throw new Error(`Google token revoke failed: ${res.status}`)
    }
  }

  /** Exchange the user's refresh token for a (cached) Google access token. */
  async getAccessToken(userId: string, refreshToken: string): Promise<string> {
    const cached = this.accessTokenCache.get(userId)
    if (cached && cached.expiresAt - Date.now() > REFRESH_BEFORE_MS) {
      return cached.token
    }
    const data = await this.requestToken({
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    })
    this.accessTokenCache.set(userId, {
      token: data.access_token,
      expiresAt: Date.now() + data.expires_in * 1000,
    })
    return data.access_token
  }

  /** Drop a cached access token — used after disconnect. */
  invalidateAccessToken(userId: string): void {
    this.accessTokenCache.delete(userId)
  }

  private async requestToken(
    params: Record<string, string>
  ): Promise<{ access_token: string; expires_in: number; refresh_token?: string; scope?: string }> {
    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      body: new URLSearchParams({
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        ...params,
      }),
    })
    if (!res.ok) {
      const body = await res.text().catch(() => "")
      throw new Error(`Google token request failed: ${res.status} ${body}`)
    }
    return (await res.json()) as {
      access_token: string
      expires_in: number
      refresh_token?: string
      scope?: string
    }
  }

  private async sign(subject: string, audience: string, ttl: string): Promise<string> {
    return await new SignJWT({})
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(subject)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime(ttl)
      .sign(this.secret)
  }

  private async verify(token: string, audience: string): Promise<string | null> {
    try {
      const { payload } = await jwtVerify(token, this.secret, { audience })
      return payload.sub ?? null
    } catch {
      // Expected for expired/forged tokens; callers treat null as unauthorized.
      return null
    }
  }
}
