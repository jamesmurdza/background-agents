/**
 * Owner-parameterized handlers for MCP connections: list, disconnect, attach
 * (GitHub, Gmail, Google Drive, Google Contacts, vendors) and the Google tool policies. The per-owner Next.js
 * route files are thin wrappers that do auth, build the McpOwner, then
 * delegate here.
 */
import type { Prisma } from "@prisma/client"
import { prisma } from "@/lib/db/prisma"
import { badRequest, internalError, notFound } from "@/lib/db/api-helpers"
import {
  GITHUB_MCP_QUALIFIED_NAME,
  GITHUB_MCP_URL,
  GMAIL_MCP_QUALIFIED_NAME,
  GMAIL_POLICY_PRESETS,
  type GmailToolPolicy,
  gmailToolPolicySchema,
  GOOGLE_CONTACTS_MCP_QUALIFIED_NAME,
  GOOGLE_CONTACTS_POLICY_PRESETS,
  type GoogleContactsToolPolicy,
  googleContactsToolPolicySchema,
  GOOGLE_DRIVE_MCP_QUALIFIED_NAME,
  GOOGLE_DRIVE_POLICY_PRESETS,
  type GoogleDriveToolPolicy,
  googleDriveToolPolicySchema,
  isGoogleDriveReadOnlyGrant,
  findMcpVendor,
  vendorQualifiedName,
} from "@background-agents/mcp"
import {
  findMcpCredential,
  GITHUB_CREDENTIAL,
  GMAIL_CREDENTIAL,
  GOOGLE_CONTACTS_CREDENTIAL,
  GOOGLE_DRIVE_CREDENTIAL,
} from "./credentials"
import { getGmailMcpUrl } from "./gmail"
import { getGoogleContactsMcpUrl } from "./google-contacts"
import { getGoogleDriveMcpUrl } from "./google-drive"
import { isVendorConnected } from "./vendors"
import {
  type McpOwner,
  ownerCreateData,
  ownerUniqueWhere,
  ownerWhere,
} from "./owner"

// =============================================================================
// List
// =============================================================================

export async function listConnectionsResponse(owner: McpOwner): Promise<Response> {
  const servers = await prisma.mcpServerConnection.findMany({
    where: ownerWhere(owner),
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      qualifiedName: true,
      displayName: true,
      iconUrl: true,
      status: true,
      lastError: true,
      toolPolicy: true,
      createdAt: true,
    },
  })
  return Response.json({ servers })
}

// =============================================================================
// Disconnect
// =============================================================================

export async function disconnectResponse(
  owner: McpOwner,
  serverId: string
): Promise<Response> {
  const server = await prisma.mcpServerConnection.findUnique({
    where: { id: serverId },
  })
  if (!server || !rowMatchesOwner(server, owner)) {
    return notFound("Server not found")
  }

  try {
    await prisma.mcpServerConnection.delete({ where: { id: serverId } })
    return Response.json({ deleted: true })
  } catch (err) {
    return internalError(err)
  }
}

// =============================================================================
// Attach (GitHub, Gmail, Google Drive, Google Contacts, vendors). The row only names the server; credentials
// come from the user's McpCredential at run time, so nothing secret is stored
// on it.
// =============================================================================

async function attachSentinelResponse(
  owner: McpOwner,
  create: Pick<
    Prisma.McpServerConnectionUncheckedCreateInput,
    "qualifiedName" | "displayName" | "mcpUrl" | "toolPolicy"
  >,
  request?: Request
): Promise<Response> {
  let toolPolicy: GmailToolPolicy | GoogleDriveToolPolicy | GoogleContactsToolPolicy | undefined
  let body: { toolPolicy?: unknown } | null | undefined
  try {
    // Next.js can provide a body stream for an empty attach POST.
    const raw = await request?.text()
    if (raw?.trim()) body = JSON.parse(raw)
  } catch {
    return badRequest("Invalid JSON body")
  }
  if (body !== undefined) {
    const parsed = TOOL_POLICY_SCHEMAS[create.qualifiedName]?.safeParse(body?.toolPolicy)
    if (!parsed?.success) return badRequest("Invalid tool policy")
    toolPolicy = parsed.data
  }
  try {
    const { id: serverId } = await prisma.mcpServerConnection.upsert({
      where: ownerUniqueWhere(owner, create.qualifiedName),
      create: {
        ...ownerCreateData(owner),
        ...create,
        ...(toolPolicy && { toolPolicy }),
        iconUrl: null,
        status: "connected",
      },
      update: {
        ...(toolPolicy && { toolPolicy }),
        status: "connected",
        lastError: null,
      },
      select: { id: true },
    })
    return Response.json({ connected: true, serverId })
  } catch (err) {
    return internalError(err)
  }
}

export async function attachGithubResponse(
  owner: McpOwner,
  userId: string
): Promise<Response> {
  const credential = await findMcpCredential(userId, GITHUB_CREDENTIAL)
  if (!credential?.installationId) {
    return Response.json(
      { error: "GitHub App not installed for this user" },
      { status: 409 }
    )
  }
  return attachSentinelResponse(owner, {
    qualifiedName: GITHUB_MCP_QUALIFIED_NAME,
    displayName: "GitHub",
    mcpUrl: GITHUB_MCP_URL,
  })
}

export async function attachGmailResponse(
  owner: McpOwner,
  userId: string,
  request?: Request
): Promise<Response> {
  if (!(await findMcpCredential(userId, GMAIL_CREDENTIAL))) {
    return Response.json(
      { error: "Google account not connected for this user" },
      { status: 409 }
    )
  }
  return attachSentinelResponse(owner, {
    qualifiedName: GMAIL_MCP_QUALIFIED_NAME,
    displayName: "Gmail",
    mcpUrl: getGmailMcpUrl(),
    // Chats start at read + draft (a person sends); scheduled jobs run
    // unattended, so they start read-only.
    toolPolicy:
      owner.kind === "chat"
        ? GMAIL_POLICY_PRESETS.readDraft
        : GMAIL_POLICY_PRESETS.readOnly,
  }, request)
}

export async function attachGoogleDriveResponse(
  owner: McpOwner,
  userId: string,
  request?: Request
): Promise<Response> {
  const credential = await findMcpCredential(userId, GOOGLE_DRIVE_CREDENTIAL)
  if (!credential) {
    return Response.json(
      { error: "Google Drive not connected for this user" },
      { status: 409 }
    )
  }
  return attachSentinelResponse(owner, {
    qualifiedName: GOOGLE_DRIVE_MCP_QUALIFIED_NAME,
    displayName: "Google Drive",
    mcpUrl: getGoogleDriveMcpUrl(),
    // Chats start at read + create (nothing existing changes); scheduled jobs
    // run unattended, and a read-only link can't write at all, so those start
    // read-only.
    toolPolicy:
      owner.kind === "chat" && !isGoogleDriveReadOnlyGrant(credential.scope)
        ? GOOGLE_DRIVE_POLICY_PRESETS.readCreate
        : GOOGLE_DRIVE_POLICY_PRESETS.readOnly,
  }, request)
}

export async function attachGoogleContactsResponse(
  owner: McpOwner,
  userId: string,
  request?: Request
): Promise<Response> {
  if (!(await findMcpCredential(userId, GOOGLE_CONTACTS_CREDENTIAL))) {
    return Response.json(
      { error: "Google Contacts not connected for this user" },
      { status: 409 }
    )
  }
  return attachSentinelResponse(owner, {
    qualifiedName: GOOGLE_CONTACTS_MCP_QUALIFIED_NAME,
    displayName: "Google Contacts",
    mcpUrl: getGoogleContactsMcpUrl(),
    // Every tool is read-only, so chats and scheduled jobs start the same.
    toolPolicy: GOOGLE_CONTACTS_POLICY_PRESETS.readOnly,
  }, request)
}

/** Attach a vendor-hosted MCP server (see MCP_VENDORS) the user has linked. */
export async function attachVendorResponse(
  owner: McpOwner,
  userId: string,
  slug: string
): Promise<Response> {
  const vendor = findMcpVendor(slug)
  if (!vendor) return notFound("Unknown MCP vendor")
  if (!(await isVendorConnected(userId, vendor))) {
    return Response.json(
      { error: `${vendor.name} account not connected for this user` },
      { status: 409 }
    )
  }
  return attachSentinelResponse(owner, {
    qualifiedName: vendorQualifiedName(vendor),
    displayName: vendor.name,
    mcpUrl: vendor.mcpUrl,
  })
}

// =============================================================================
// Tool policy update (Gmail, Google Drive, Google Contacts)
// =============================================================================

/** Servers we host ourselves, each with its own tool policy schema. */
const TOOL_POLICY_SCHEMAS: Record<
  string,
  | typeof gmailToolPolicySchema
  | typeof googleDriveToolPolicySchema
  | typeof googleContactsToolPolicySchema
> = {
  [GMAIL_MCP_QUALIFIED_NAME]: gmailToolPolicySchema,
  [GOOGLE_DRIVE_MCP_QUALIFIED_NAME]: googleDriveToolPolicySchema,
  [GOOGLE_CONTACTS_MCP_QUALIFIED_NAME]: googleContactsToolPolicySchema,
}

export async function updateToolPolicyResponse(
  owner: McpOwner,
  serverId: string,
  body: unknown
): Promise<Response> {
  const server = await prisma.mcpServerConnection.findUnique({
    where: { id: serverId },
    select: { chatId: true, scheduledJobId: true, qualifiedName: true },
  })
  if (!server || !rowMatchesOwner(server, owner)) {
    return notFound("Server not found")
  }
  const schema = TOOL_POLICY_SCHEMAS[server.qualifiedName]
  if (!schema) {
    return badRequest("Only Gmail, Google Drive and Google Contacts connections have a tool policy")
  }
  const parsed = schema.safeParse(
    (body as { toolPolicy?: unknown } | null)?.toolPolicy
  )
  if (!parsed.success) {
    return badRequest(`Invalid toolPolicy: ${parsed.error.message}`)
  }

  try {
    await prisma.mcpServerConnection.update({
      where: { id: serverId },
      data: { toolPolicy: parsed.data },
    })
    return Response.json({ toolPolicy: parsed.data })
  } catch (err) {
    return internalError(err)
  }
}

// =============================================================================
// Helpers
// =============================================================================

function rowMatchesOwner(
  row: { chatId: string | null; scheduledJobId: string | null },
  owner: McpOwner
): boolean {
  return owner.kind === "chat"
    ? row.chatId === owner.id
    : row.scheduledJobId === owner.id
}
