/**
 * Per-connection policy for the Google Drive MCP server.
 *
 * The policy is the security boundary: the agent only ever holds a token for
 * our MCP server, never a Google credential, so anything the server refuses
 * here the agent cannot do at all.
 *
 * Client-safe (zod only): the web UI imports it via
 * `@background-agents/mcp/google-drive/policy`.
 */

import { z } from "zod"

export { GOOGLE_DRIVE_MCP_QUALIFIED_NAME } from "./constants"

export const GOOGLE_DRIVE_TOOL_NAMES = [
  "search_files",
  "get_file",
  "read_file",
  "download_file",
  "upload_file",
  "create_folder",
  "create_file",
  "copy_file",
  "update_file_content",
  "rename_file",
  "move_file",
  "trash_file",
] as const

export type GoogleDriveToolName = (typeof GOOGLE_DRIVE_TOOL_NAMES)[number]

export const googleDriveToolPolicySchema = z.object({
  /** Tools the agent may see and call. Anything else isn't registered. */
  allowedTools: z.array(z.enum(GOOGLE_DRIVE_TOOL_NAMES)),
  /** Upper bound on search page size. */
  maxResults: z.number().int().min(1).max(100).optional(),
  /** Folder allowlist, including each folder's descendants. */
  allowedFolderIds: z.array(z.string().regex(/^[\w-]+$/)).min(1).optional(),
  /** Legacy single-folder policy, used when allowedFolderIds is absent. */
  restrictToFolderId: z.string().regex(/^[\w-]+$/).optional(),
  /** Reach shared drives too. Off means My Drive and files shared with you. */
  includeSharedDrives: z.boolean().optional(),
  /** Edit, rename, move and trash only files the user owns. */
  onlyOwnedFiles: z.boolean().optional(),
})

export type GoogleDriveToolPolicy = z.infer<typeof googleDriveToolPolicySchema>

export const GOOGLE_DRIVE_READ_TOOLS: GoogleDriveToolName[] = [
  "search_files",
  "get_file",
  "read_file",
  "download_file",
]
const READ_TOOLS = GOOGLE_DRIVE_READ_TOOLS
/** Tools that only add new files and never change existing ones. */
const CREATE_TOOLS: GoogleDriveToolName[] = ["upload_file", "create_folder", "create_file", "copy_file"]

export const GOOGLE_DRIVE_POLICY_PRESETS = {
  readOnly: { allowedTools: READ_TOOLS },
  readCreate: { allowedTools: [...READ_TOOLS, ...CREATE_TOOLS] },
  full: { allowedTools: [...GOOGLE_DRIVE_TOOL_NAMES] },
} satisfies Record<string, GoogleDriveToolPolicy>

export const DEFAULT_GOOGLE_DRIVE_POLICY: GoogleDriveToolPolicy =
  GOOGLE_DRIVE_POLICY_PRESETS.readOnly

/**
 * Parse a stored policy. A missing or invalid value falls back to the
 * read-only default rather than failing open.
 */
export function parseGoogleDriveToolPolicy(value: unknown): GoogleDriveToolPolicy {
  if (value == null) return DEFAULT_GOOGLE_DRIVE_POLICY
  const parsed = googleDriveToolPolicySchema.safeParse(value)
  if (parsed.success) return parsed.data
  console.warn(
    "[google-drive-mcp] invalid stored tool policy, using read-only default:",
    parsed.error.message
  )
  return DEFAULT_GOOGLE_DRIVE_POLICY
}

/**
 * Get a folder id from what a user pastes: a folder URL
 * (https://drive.google.com/drive/folders/<id>), an `?id=<id>` link, or the
 * bare id. Returns null when it isn't any of those.
 */
export function parseDriveFolderId(input: string): string | null {
  const text = input.trim()
  const match =
    text.match(/\/folders\/([\w-]+)/) ?? text.match(/[?&]id=([\w-]+)/) ?? text.match(/^([\w-]+)$/)
  return match?.[1] ?? null
}
