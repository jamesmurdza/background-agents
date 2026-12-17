/**
 * /api/mcp/google-drive
 *
 * Our Google Drive MCP server (Streamable HTTP, stateless). The agent
 * authenticates with a connection token from the Google Drive provider; we
 * load that connection's tool policy and its owner's Google refresh token on
 * every request, so a policy change or disconnect takes effect on the next
 * call.
 */

import { prisma } from "@/lib/db/prisma"
import { decrypt } from "@/lib/db/encryption"
import { serverConfigError, unauthorized } from "@/lib/db/api-helpers"
import { GOOGLE_DRIVE_CONFIG_VARS, getGoogleDriveProvider, getGoogleDriveMcpUrl } from "@/lib/mcp/google-drive"
import { GOOGLE_DRIVE_CREDENTIAL } from "@/lib/mcp/credentials"
import {
  GOOGLE_DRIVE_MCP_QUALIFIED_NAME,
  isGoogleDriveReadOnlyGrant,
  parseGoogleDriveToolPolicy,
  serveGoogleDriveMcp,
  serveGoogleDriveTransfer,
  type GoogleDriveTransfer,
} from "@background-agents/mcp"

const ownerUserSelect = {
  select: {
    user: {
      select: {
        id: true,
        mcpCredentials: {
          where: { provider: GOOGLE_DRIVE_CREDENTIAL },
          select: { refreshTokenEncrypted: true, scope: true },
        },
      },
    },
  },
}

async function handle(req: Request): Promise<Response> {
  const provider = getGoogleDriveProvider()
  if (!provider) return serverConfigError(GOOGLE_DRIVE_CONFIG_VARS)

  const bearer = req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1]
  const transferToken = new URL(req.url).searchParams.get("transfer")
  const transferGrant = transferToken ? await provider.verifyTransferToken(transferToken) : null
  const connectionId = transferToken
    ? transferGrant?.connectionId
    : bearer ? await provider.verifyConnectionToken(bearer) : null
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
    row.qualifiedName !== GOOGLE_DRIVE_MCP_QUALIFIED_NAME ||
    row.status !== "connected"
  ) {
    return unauthorized()
  }

  const user = row.chat?.user ?? row.scheduledJob?.user
  const credential = user?.mcpCredentials[0]
  const encryptedRefreshToken = credential?.refreshTokenEncrypted
  if (!user || !encryptedRefreshToken) {
    return Response.json(
      { error: "Google Drive not connected for this user" },
      { status: 409 }
    )
  }

  const options = {
    policy: parseGoogleDriveToolPolicy(row.toolPolicy),
    readOnly: isGoogleDriveReadOnlyGrant(credential?.scope),
    getAccessToken: () =>
      provider.getAccessToken(user.id, decrypt(encryptedRefreshToken)),
    getTransferUrl: async (transfer: GoogleDriveTransfer) => {
      const url = new URL(getGoogleDriveMcpUrl())
      url.searchParams.set("transfer", await provider.signTransferToken(connectionId, transfer))
      return url.toString()
    },
  }
  if (transferGrant) {
    const response = await serveGoogleDriveTransfer(req, options, transferGrant.transfer)
    response.headers.set("Cache-Control", "no-store")
    response.headers.set("Referrer-Policy", "no-referrer")
    return response
  }
  return serveGoogleDriveMcp(req, options)
}

export { handle as GET, handle as POST, handle as DELETE, handle as PUT }
