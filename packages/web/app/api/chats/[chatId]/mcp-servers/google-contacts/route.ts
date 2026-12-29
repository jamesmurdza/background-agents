/**
 * POST /api/chats/<chatId>/mcp-servers/google-contacts
 *
 * Add a sentinel row pointing at our Google Contacts MCP server. The runtime
 * loader mints a per-turn connection token; the row's toolPolicy scopes the
 * tools.
 */
import { resolveMcpOwner } from "@/lib/mcp/owner"
import { attachGoogleContactsResponse } from "@/lib/mcp/connections"

export async function POST(
  req: Request,
  { params }: { params: Promise<{ chatId: string }> }
): Promise<Response> {
  const { chatId } = await params

  const resolved = await resolveMcpOwner({ kind: "chat", id: chatId })
  if (!resolved.ok) return resolved.response
  return attachGoogleContactsResponse(resolved.owner, resolved.userId, req)
}
