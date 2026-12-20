/**
 * Google Drive MCP constants.
 */

/**
 * Sentinel qualifiedName for the Google Drive MCP row in McpServerConnection.
 * Like Gmail, the server behind it is our own (see ./server.ts), hosted by the
 * web app, so there is no fixed URL constant here.
 */
export const GOOGLE_DRIVE_MCP_QUALIFIED_NAME = "google/drive"

export const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3"
export const DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3"

/**
 * The full `drive` scope: reorganizing existing files needs it (`drive.file`
 * only reaches files this app created). We request it once and narrow per
 * connection with the tool policy, which is enforced server-side — the agent
 * never holds the Google token. The server has no tool that permanently
 * deletes, empties the trash, or changes sharing.
 */
export const GOOGLE_DRIVE_OAUTH_SCOPE = "https://www.googleapis.com/auth/drive"

/**
 * Read-only alternative for users who never want the agent to change
 * anything. Google itself then refuses every write, whatever the policy says.
 */
export const GOOGLE_DRIVE_READONLY_OAUTH_SCOPE = "https://www.googleapis.com/auth/drive.readonly"

/**
 * Whether a granted scope string (space-separated, as Google returns it) is
 * read-only. A missing scope means the default full grant.
 */
export function isGoogleDriveReadOnlyGrant(scope: string | null | undefined): boolean {
  return !!scope && !scope.split(" ").includes(GOOGLE_DRIVE_OAUTH_SCOPE)
}
