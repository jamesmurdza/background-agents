/**
 * Google Contacts MCP provider exports.
 */

export { GOOGLE_CONTACTS_MCP_QUALIFIED_NAME, GOOGLE_CONTACTS_OAUTH_SCOPE } from "./constants"
export {
  GOOGLE_CONTACTS_TOOL_NAMES,
  type GoogleContactsToolName,
  googleContactsToolPolicySchema,
  type GoogleContactsToolPolicy,
  GOOGLE_CONTACTS_POLICY_PRESETS,
  DEFAULT_GOOGLE_CONTACTS_POLICY,
  parseGoogleContactsToolPolicy,
} from "./policy"
export {
  createGoogleContactsMcpProvider,
  GoogleContactsMcpProvider,
  type GoogleContactsMcpConfig,
} from "./provider"
export { serveGoogleContactsMcp, type ServeGoogleContactsMcpOptions } from "./server"
