-- The OAuth scopes Google granted for a Google Drive link, so a read-only
-- (drive.readonly) link can be told from a full one.
ALTER TABLE "McpCredential" ADD COLUMN "scope" TEXT;
