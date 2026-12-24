/**
 * Per-connection policy for the Google Contacts MCP server.
 *
 * The policy is the security boundary: the agent only ever holds a token for
 * our MCP server, never a Google credential, so anything the server refuses
 * here the agent cannot do at all.
 *
 * Client-safe (zod only): the web UI imports it via
 * `@background-agents/mcp/google-contacts/policy`.
 */

import { z } from "zod"

export { GOOGLE_CONTACTS_MCP_QUALIFIED_NAME } from "./constants"

export const GOOGLE_CONTACTS_TOOL_NAMES = [
  "search_contacts",
  "list_contacts",
  "get_contact",
] as const

export type GoogleContactsToolName = (typeof GOOGLE_CONTACTS_TOOL_NAMES)[number]

export const googleContactsToolPolicySchema = z.object({
  /** Tools the agent may see and call. Anything else isn't registered. */
  allowedTools: z.array(z.enum(GOOGLE_CONTACTS_TOOL_NAMES)),
  /** Upper bound on search/list page size. */
  maxResults: z.number().int().min(1).max(100).optional(),
})

export type GoogleContactsToolPolicy = z.infer<typeof googleContactsToolPolicySchema>

export const GOOGLE_CONTACTS_POLICY_PRESETS = {
  /** Every tool is read-only, so this is also full access. */
  readOnly: { allowedTools: [...GOOGLE_CONTACTS_TOOL_NAMES] },
  /** Look up specific people, but not page through the whole address book. */
  lookupOnly: { allowedTools: ["search_contacts", "get_contact"] },
} satisfies Record<string, GoogleContactsToolPolicy>

export const DEFAULT_GOOGLE_CONTACTS_POLICY: GoogleContactsToolPolicy =
  GOOGLE_CONTACTS_POLICY_PRESETS.readOnly

/**
 * Parse a stored policy. A missing or invalid value falls back to the
 * read-only default rather than failing open.
 */
export function parseGoogleContactsToolPolicy(value: unknown): GoogleContactsToolPolicy {
  if (value == null) return DEFAULT_GOOGLE_CONTACTS_POLICY
  const parsed = googleContactsToolPolicySchema.safeParse(value)
  if (parsed.success) return parsed.data
  console.warn(
    "[google-contacts-mcp] invalid stored tool policy, using read-only default:",
    parsed.error.message
  )
  return DEFAULT_GOOGLE_CONTACTS_POLICY
}
