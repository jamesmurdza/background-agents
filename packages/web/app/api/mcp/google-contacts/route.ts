/**
 * /api/mcp/google-contacts
 *
 * Our Google Contacts MCP server (Streamable HTTP, stateless). The agent
 * authenticates with a connection token from the Google Contacts provider; we
 * load that connection's tool policy and its owner's Google refresh token on
 * every request, so a policy change or disconnect takes effect on the next
 * call.
 */

import { prisma } from "@/lib/db/prisma"
import { decrypt } from "@/lib/db/encryption"
import { serverConfigError, unauthorized } from "@/lib/db/api-helpers"
import {
  GOOGLE_CONTACTS_CONFIG_VARS,
  getGoogleContactsProvider,
} from "@/lib/mcp/google-contacts"
import { GOOGLE_CONTACTS_CREDENTIAL } from "@/lib/mcp/credentials"
import {
  GOOGLE_CONTACTS_MCP_QUALIFIED_NAME,
  parseGoogleContactsToolPolicy,
  serveGoogleContactsMcp,
} from "@background-agents/mcp"

const ownerUserSelect = {
  select: {
    user: {
      select: {
        id: true,
        mcpCredentials: {
          where: { provider: GOOGLE_CONTACTS_CREDENTIAL },
          select: { refreshTokenEncrypted: true },
        },
      },
    },
  },
}

async function handle(req: Request): Promise<Response> {
  const provider = getGoogleContactsProvider()
  if (!provider) return serverConfigError(GOOGLE_CONTACTS_CONFIG_VARS)

  const bearer = req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1]
  const connectionId = bearer ? await provider.verifyConnectionToken(bearer) : null
  if (!connectionId) return unauthorized()

  const row = await prisma.mcpServerConnection.findUnique({
    where: { id: connectionId },
    select: {
      qualifiedName: true,
      status: true,
      toolPolicy: true,
      chat: ownerUserSelect,
      scheduledJob: ownerUserSelect,
    },
  })
  // A deleted or disconnected row revokes the token even before it expires.
  if (
    !row ||
    row.qualifiedName !== GOOGLE_CONTACTS_MCP_QUALIFIED_NAME ||
    row.status !== "connected"
  ) {
    return unauthorized()
  }

  const user = row.chat?.user ?? row.scheduledJob?.user
  const encryptedRefreshToken = user?.mcpCredentials[0]?.refreshTokenEncrypted
  if (!user || !encryptedRefreshToken) {
    return Response.json(
      { error: "Google Contacts not connected for this user" },
      { status: 409 }
    )
  }

  return serveGoogleContactsMcp(req, {
    policy: parseGoogleContactsToolPolicy(row.toolPolicy),
    getAccessToken: () =>
      provider.getAccessToken(user.id, decrypt(encryptedRefreshToken)),
  })
}

export { handle as GET, handle as POST, handle as DELETE }
