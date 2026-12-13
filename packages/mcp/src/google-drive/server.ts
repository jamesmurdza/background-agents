/**
 * Google Drive MCP server, built per request from a connection's policy.
 *
 * Tools outside `policy.allowedTools` are never registered, so they're absent
 * from tools/list and calling them fails. A thrown error goes back to the
 * agent as a tool error.
 *
 * Deliberately missing: permanent delete, emptying the trash, and anything
 * that touches sharing/permissions. `trash_file` only moves a file to the
 * trash, where Google keeps it for 30 days, so even with every tool enabled a
 * human can undo what the agent did.
 *
 * Runs stateless: every HTTP request gets a fresh server + transport, so a
 * policy change applies to the very next tool call.
 */

import { randomUUID } from "node:crypto"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { z } from "zod"
import { DRIVE_API_BASE, DRIVE_UPLOAD_BASE } from "./constants"
import type { GoogleDriveToolName, GoogleDriveToolPolicy } from "./policy"

export interface ServeGoogleDriveMcpOptions {
  policy: GoogleDriveToolPolicy
  /** Called lazily, only when a tool actually hits the Drive API. */
  getAccessToken: () => Promise<string>
}

interface DriveFile {
  id: string
  name: string
  mimeType: string
  parents?: string[]
  size?: string
}

const FOLDER_MIME = "application/vnd.google-apps.folder"
const GOOGLE_APPS_PREFIX = "application/vnd.google-apps."

/** Metadata returned for every file the agent sees. */
const FILE_FIELDS = "id,name,mimeType,parents,modifiedTime,size,webViewLink,trashed,driveId"

/** Google-native files read_file exports, and the text format it uses. */
const EXPORT_FORMATS: Record<string, string> = {
  "application/vnd.google-apps.document": "text/markdown",
  "application/vnd.google-apps.spreadsheet": "text/csv",
  "application/vnd.google-apps.presentation": "text/plain",
}

/** Google-native files update_file_content can overwrite, and the default upload format. */
const IMPORT_FORMATS: Record<string, string> = {
  "application/vnd.google-apps.document": "text/plain",
  "application/vnd.google-apps.spreadsheet": "text/csv",
}

const CONVERT_TARGETS = {
  document: "application/vnd.google-apps.document",
  spreadsheet: "application/vnd.google-apps.spreadsheet",
} as const

const DEFAULT_MAX_RESULTS = 25
/** Keep one long file from flooding the agent's context. */
const MAX_CONTENT_CHARS = 100_000
/** Don't download a huge "text" file just to truncate it. */
const MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024

/** Shared drives are only included when every request opts in. */
const ALL_DRIVES = { supportsAllDrives: "true" }

const mimeTypeSchema = z
  .string()
  .regex(/^[\w.+-]+\/[\w.+-]+$/, "Must be a MIME type like text/plain")

export async function serveGoogleDriveMcp(
  req: Request,
  options: ServeGoogleDriveMcpOptions
): Promise<Response> {
  const server = createGoogleDriveMcpServer(options)
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
  })
  await server.connect(transport)
  return transport.handleRequest(req)
}

function createGoogleDriveMcpServer({
  policy,
  getAccessToken,
}: ServeGoogleDriveMcpOptions): McpServer {
  const server = new McpServer({ name: "google-drive", version: "0.1.0" })

  async function request(
    path: string,
    {
      params = {},
      method = "GET",
      body,
      contentType = "application/json",
      base = DRIVE_API_BASE,
    }: {
      params?: Record<string, string>
      method?: string
      body?: string
      contentType?: string
      base?: string
    } = {}
  ): Promise<Response> {
    const query = new URLSearchParams(params).toString()
    const res = await fetch(`${base}${path}${query ? `?${query}` : ""}`, {
      method,
      body,
      headers: {
        Authorization: `Bearer ${await getAccessToken()}`,
        "Content-Type": contentType,
      },
    })
    if (!res.ok) {
      const text = await res.text().catch(() => "")
      throw new Error(`Google Drive API ${res.status}: ${text}`)
    }
    return res
  }

  async function api<T>(path: string, options?: Parameters<typeof request>[1]): Promise<T> {
    const text = await (await request(path, options)).text()
    return (text ? JSON.parse(text) : undefined) as T
  }

  function fileUrl(fileId: string): string {
    return `/files/${encodeURIComponent(fileId)}`
  }

  function getFile(fileId: string): Promise<DriveFile> {
    return api<DriveFile>(fileUrl(fileId), { params: { ...ALL_DRIVES, fields: FILE_FIELDS } })
  }

  function updateFile(
    fileId: string,
    metadata: Record<string, unknown>,
    params: Record<string, string> = {}
  ): Promise<DriveFile> {
    return api<DriveFile>(fileUrl(fileId), {
      method: "PATCH",
      params: { ...ALL_DRIVES, ...params, fields: FILE_FIELDS },
      body: JSON.stringify(metadata),
    })
  }

  function register<Shape extends z.ZodRawShape>(
    name: GoogleDriveToolName,
    description: string,
    inputSchema: Shape,
    run: (args: z.infer<z.ZodObject<Shape>>) => Promise<unknown>
  ): void {
    if (!policy.allowedTools.includes(name)) return
    // Widened to the non-generic shape: the SDK's callback type is a
    // conditional that can't resolve through our `Shape` generic. The SDK
    // validates args against `inputSchema` before calling us.
    const schema: z.ZodRawShape = inputSchema
    server.registerTool(name, { description, inputSchema: schema }, async (args) => {
      try {
        const result = await run(args as z.infer<z.ZodObject<Shape>>)
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }] }
      } catch (error) {
        console.warn(
          `[google-drive-mcp] ${name} failed:`,
          error instanceof Error ? error.message : error
        )
        throw error
      }
    })
  }

  register(
    "search_files",
    "Search Google Drive (My Drive and shared drives). Returns file ids, names, types and links. " +
      "Trashed files are excluded unless includeTrashed is set.",
    {
      query: z
        .string()
        .optional()
        .describe(
          "Drive search query, e.g. \"name contains 'budget'\", \"fullText contains 'Q3'\" or " +
            "\"mimeType = 'application/vnd.google-apps.folder'\""
        ),
      folderId: z
        .string()
        .optional()
        .describe("Only list direct children of this folder ('root' for the top of My Drive)"),
      includeTrashed: z.boolean().optional(),
      maxResults: z.number().int().min(1).max(100).optional(),
      pageToken: z.string().optional().describe("nextPageToken from a previous search"),
    },
    async ({ query, folderId, includeTrashed, maxResults, pageToken }) => {
      const limit = Math.min(
        maxResults ?? DEFAULT_MAX_RESULTS,
        policy.maxResults ?? Number.POSITIVE_INFINITY
      )
      const clauses = [
        query ? `(${query})` : null,
        folderId ? `'${escapeQueryString(folderId)}' in parents` : null,
        includeTrashed ? null : "trashed = false",
      ].filter((c): c is string => c !== null)
      const params: Record<string, string> = {
        ...ALL_DRIVES,
        includeItemsFromAllDrives: "true",
        corpora: "allDrives",
        pageSize: String(limit),
        fields: `nextPageToken,incompleteSearch,files(${FILE_FIELDS})`,
      }
      if (clauses.length > 0) params.q = clauses.join(" and ")
      if (pageToken) params.pageToken = pageToken
      const data = await api<{
        files?: DriveFile[]
        nextPageToken?: string
        incompleteSearch?: boolean
      }>("/files", { params })
      return {
        files: data.files ?? [],
        nextPageToken: data.nextPageToken,
        incompleteSearch: data.incompleteSearch || undefined,
      }
    }
  )

  register(
    "get_file",
    "Get a file's or folder's metadata: name, type, parent folders, owners, size, link.",
    { fileId: z.string() },
    async ({ fileId }) =>
      api(fileUrl(fileId), {
        params: {
          ...ALL_DRIVES,
          fields: `${FILE_FIELDS},createdTime,description,owners(displayName,emailAddress)`,
        },
      })
  )

  register(
    "read_file",
    "Read a file's contents as text. Google Docs come back as Markdown, Sheets as CSV " +
      "(first sheet only) and Slides as plain text. Other files must be text (txt, md, csv, json, ...).",
    { fileId: z.string() },
    async ({ fileId }) => {
      const file = await getFile(fileId)
      const exportAs = EXPORT_FORMATS[file.mimeType]
      let text: string
      if (exportAs) {
        text = await (
          await request(`${fileUrl(fileId)}/export`, { params: { mimeType: exportAs } })
        ).text()
      } else if (file.mimeType.startsWith(GOOGLE_APPS_PREFIX)) {
        throw new Error(`Can't read the contents of a ${file.mimeType}`)
      } else if (!isTextMimeType(file.mimeType)) {
        throw new Error(
          `"${file.name}" is a binary file (${file.mimeType}); only text files and ` +
            "Google Docs, Sheets and Slides can be read"
        )
      } else if (Number(file.size ?? 0) > MAX_DOWNLOAD_BYTES) {
        throw new Error(`"${file.name}" is too large to read (${file.size} bytes)`)
      } else {
        text = await (
          await request(fileUrl(fileId), { params: { ...ALL_DRIVES, alt: "media" } })
        ).text()
      }
      return {
        id: file.id,
        name: file.name,
        mimeType: file.mimeType,
        format: exportAs ?? file.mimeType,
        content: text.slice(0, MAX_CONTENT_CHARS),
        truncated: text.length > MAX_CONTENT_CHARS || undefined,
      }
    }
  )

  register(
    "create_folder",
    "Create a folder.",
    {
      name: z.string().min(1),
      parentId: z.string().optional().describe("Folder to create it in. Defaults to the top of My Drive."),
    },
    async ({ name, parentId }) =>
      api<DriveFile>("/files", {
        method: "POST",
        params: { ...ALL_DRIVES, fields: FILE_FIELDS },
        body: JSON.stringify({
          name,
          mimeType: FOLDER_MIME,
          parents: parentId ? [parentId] : undefined,
        }),
      })
  )

  register(
    "create_file",
    "Create a new file from text. Set convertTo to turn it into a Google Doc " +
      "(from text/plain, text/markdown or text/html) or a Google Sheet (from text/csv).",
    {
      name: z.string().min(1),
      content: z.string(),
      mimeType: mimeTypeSchema
        .optional()
        .describe("MIME type of `content`, e.g. text/markdown. Defaults to text/plain."),
      convertTo: z.enum(["document", "spreadsheet"]).optional(),
      parentId: z.string().optional().describe("Folder to create it in. Defaults to the top of My Drive."),
    },
    async ({ name, content, mimeType = "text/plain", convertTo, parentId }) => {
      const metadata = {
        name,
        mimeType: convertTo ? CONVERT_TARGETS[convertTo] : mimeType,
        parents: parentId ? [parentId] : undefined,
      }
      const boundary = `drive-mcp-${randomUUID()}`
      const body = [
        `--${boundary}`,
        "Content-Type: application/json; charset=UTF-8",
        "",
        JSON.stringify(metadata),
        `--${boundary}`,
        `Content-Type: ${mimeType}; charset=UTF-8`,
        "",
        content,
        `--${boundary}--`,
      ].join("\r\n")
      return api<DriveFile>("/files", {
        method: "POST",
        base: DRIVE_UPLOAD_BASE,
        params: { ...ALL_DRIVES, uploadType: "multipart", fields: FILE_FIELDS },
        contentType: `multipart/related; boundary=${boundary}`,
        body,
      })
    }
  )

  register(
    "copy_file",
    "Copy a file (not a folder). The original is unchanged.",
    {
      fileId: z.string(),
      name: z.string().min(1).optional().describe("Defaults to \"Copy of <name>\""),
      parentId: z.string().optional().describe("Folder for the copy. Defaults to the original's folder."),
    },
    async ({ fileId, name, parentId }) =>
      api<DriveFile>(`${fileUrl(fileId)}/copy`, {
        method: "POST",
        params: { ...ALL_DRIVES, fields: FILE_FIELDS },
        body: JSON.stringify({ name, parents: parentId ? [parentId] : undefined }),
      })
  )

  register(
    "update_file_content",
    "Replace the whole contents of a text file, Google Doc or Google Sheet. " +
      "Drive keeps the previous version in the file's version history.",
    {
      fileId: z.string(),
      content: z.string(),
      mimeType: mimeTypeSchema
        .optional()
        .describe(
          "MIME type of `content`. Defaults to the file's own type, text/plain for a Doc, or text/csv for a Sheet."
        ),
    },
    async ({ fileId, content, mimeType }) => {
      const file = await getFile(fileId)
      const isGoogleFile = file.mimeType.startsWith(GOOGLE_APPS_PREFIX)
      if (isGoogleFile ? !IMPORT_FORMATS[file.mimeType] : !isTextMimeType(file.mimeType)) {
        throw new Error(
          `Can't overwrite "${file.name}" (${file.mimeType}); only text files, Google Docs and Google Sheets`
        )
      }
      return api<DriveFile>(fileUrl(fileId), {
        method: "PATCH",
        base: DRIVE_UPLOAD_BASE,
        params: { ...ALL_DRIVES, uploadType: "media", fields: FILE_FIELDS },
        contentType: `${mimeType ?? IMPORT_FORMATS[file.mimeType] ?? file.mimeType}; charset=UTF-8`,
        body: content,
      })
    }
  )

  register(
    "rename_file",
    "Rename a file or folder.",
    { fileId: z.string(), name: z.string().min(1) },
    async ({ fileId, name }) => updateFile(fileId, { name })
  )

  register(
    "move_file",
    "Move a file or folder into another folder.",
    {
      fileId: z.string(),
      newParentId: z.string().describe("Destination folder id ('root' for the top of My Drive)"),
    },
    async ({ fileId, newParentId }) => {
      // A file shared with the user may have no parent they can see; then
      // this just adds it to the destination.
      const { parents = [] } = await getFile(fileId)
      const params: Record<string, string> = { addParents: newParentId }
      if (parents.length > 0) params.removeParents = parents.join(",")
      return updateFile(fileId, {}, params)
    }
  )

  register(
    "trash_file",
    "Move a file or folder (with its contents) to the trash. It is not deleted: " +
      "Google keeps it in the trash for 30 days, and it can be restored from there.",
    { fileId: z.string() },
    async ({ fileId }) => updateFile(fileId, { trashed: true })
  )

  return server
}

/** Quote a value for a single-quoted string in a Drive search query. */
function escapeQueryString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")
}

const TEXT_APPLICATION_TYPES = new Set([
  "application/json",
  "application/xml",
  "application/javascript",
  "application/x-javascript",
  "application/typescript",
  "application/x-yaml",
  "application/yaml",
  "application/x-sh",
  "application/sql",
  "application/x-ndjson",
  "application/rtf",
])

function isTextMimeType(mimeType: string): boolean {
  return (
    mimeType.startsWith("text/") ||
    TEXT_APPLICATION_TYPES.has(mimeType) ||
    mimeType.endsWith("+json") ||
    mimeType.endsWith("+xml")
  )
}
