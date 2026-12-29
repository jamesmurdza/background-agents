/**
 * Google Contacts MCP constants.
 */

/**
 * Sentinel qualifiedName for the Google Contacts MCP row in
 * McpServerConnection. Like Gmail, the server behind it is our own (see
 * ./server.ts), hosted by the web app, so there is no fixed URL constant here.
 */
export const GOOGLE_CONTACTS_MCP_QUALIFIED_NAME = "google/contacts"

export const PEOPLE_API_BASE = "https://people.googleapis.com/v1"

/**
 * Read-only: the server has no tool that creates, edits or deletes contacts,
 * and Google itself refuses any write made with this grant.
 */
export const GOOGLE_CONTACTS_OAUTH_SCOPE = "https://www.googleapis.com/auth/contacts.readonly"
