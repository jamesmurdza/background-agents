/**
 * Google Drive MCP server, built per request from a connection's policy.
 *
 * Tools outside `policy.allowedTools` (or, on a read-only Google grant, any
 * tool that writes) are never registered, so they're absent from tools/list
 * and calling them fails. The folder, shared-drive and ownership limits are
 * checked inside each handler; a thrown error goes back to the agent as a
 * tool error.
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
import {
  DRIVE_MAX_DOWNLOAD_BYTES,
  DRIVE_MAX_UPLOAD_BYTES,
  DRIVE_TRANSFER_TTL_SECONDS,
  driveDownloadSchema,
  driveUploadSchema,
  type GoogleDriveTransfer,
} from "./transfer"
import {
  GOOGLE_DRIVE_READ_TOOLS,
  type GoogleDriveToolName,
  type GoogleDriveToolPolicy,
} from "./policy"

export interface ServeGoogleDriveMcpOptions {
  policy: GoogleDriveToolPolicy
  /** Called lazily, only when a tool actually hits the Drive API. */
  getAccessToken: () => Promise<string>
  /**
   * The user linked Drive read-only (see isGoogleDriveReadOnlyGrant). Write
   * tools are then hidden; Google would refuse them anyway.
   */
  readOnly?: boolean
  /** Issue a URL handled by serveGoogleDriveTransfer with the current connection's policy. */
  getTransferUrl?: (transfer: GoogleDriveTransfer) => Promise<string>
}

interface DriveFile {
  id: string
  name: string
  mimeType: string
  parents?: string[]
  size?: string
  /** Set for files in a shared drive. */
  driveId?: string
  ownedByMe?: boolean
  capabilities?: { canDownload?: boolean }
}

const FOLDER_MIME = "application/vnd.google-apps.folder"
const GOOGLE_APPS_PREFIX = "application/vnd.google-apps."

/** Metadata returned for every file the agent sees. */
const FILE_FIELDS =
  "id,name,mimeType,parents,modifiedTime,size,webViewLink,trashed,driveId,ownedByMe,capabilities(canDownload)"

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

/** Folder nesting we follow when checking the folder limit. */
const MAX_FOLDER_DEPTH = 50

/** Shared drives are only included when every request opts in. */
const ALL_DRIVES = { supportsAllDrives: "true" }

const DESTINATION_DESCRIPTION =
  "Folder to create it in. Required with multiple allowed folders. Defaults to the single " +
  "allowed folder or the top of My Drive when unrestricted."

const mimeTypeSchema = z
  .string()
  .regex(/^[\w.+-]+\/[\w.+-]+$/, "Must be a MIME type like text/plain")

export async function serveGoogleDriveMcp(
  req: Request,
  options: ServeGoogleDriveMcpOptions
): Promise<Response> {
  const { server } = createGoogleDriveMcpServer(options)
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
  })
  await server.connect(transport)
  return transport.handleRequest(req)
}

/** Call only after verifying a transfer token and loading the connection's current policy. */
export async function serveGoogleDriveTransfer(
  req: Request,
  options: ServeGoogleDriveMcpOptions,
  transfer: GoogleDriveTransfer
): Promise<Response> {
  const tool = transfer.operation === "download" ? "download_file" : "upload_file"
  if (!options.policy.allowedTools.includes(tool) ||
      (options.readOnly && transfer.operation === "upload")) {
    return Response.json({ error: "This connection does not allow this transfer" }, { status: 403 })
  }
  const method = transfer.operation === "download" ? "GET" : "PUT"
  if (req.method !== method) {
    return new Response(null, { status: 405, headers: { Allow: method } })
  }
  try {
    return await createGoogleDriveMcpServer(options).transferFile(req, transfer)
  } catch (error) {
    // Transfer failures become HTTP errors so curl --fail can report them; never log URLs/tokens.
    console.warn("[google-drive-mcp] file transfer failed:", error instanceof Error ? error.message : "Unknown error")
    return Response.json({ error: error instanceof Error ? error.message : "File transfer failed" }, { status: 400 })
  }
}

function createGoogleDriveMcpServer({
  policy,
  getAccessToken,
  readOnly = false,
  getTransferUrl,
}: ServeGoogleDriveMcpOptions) {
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
      body?: string | Uint8Array<ArrayBuffer>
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

  // The server lives for one request, so per-request caches can't go stale
  // across tool calls.
  const fileCache = new Map<string, Promise<DriveFile>>()
  function getFile(fileId: string): Promise<DriveFile> {
    let file = fileCache.get(fileId)
    if (!file) {
      file = api<DriveFile>(fileUrl(fileId), { params: { ...ALL_DRIVES, fields: FILE_FIELDS } })
      fileCache.set(fileId, file)
    }
    return file
  }

  // ---------- limits ----------

  const folderIds = [...new Set(policy.allowedFolderIds ??
    (policy.restrictToFolderId ? [policy.restrictToFolderId] : []))]
  let scopeRoots: Promise<Set<string>> | undefined

  function getScopeRoots(): Promise<Set<string>> {
    scopeRoots ??= Promise.all(folderIds.map(async (folderId) => {
      const folder = await getFile(folderId)
      if (folder.mimeType !== FOLDER_MIME) {
        throw new Error("A folder in this connection's allowlist is not a folder")
      }
      return folder.id
    })).then((ids) => new Set(ids))
    return scopeRoots
  }

  /** Whether a file is an allowed folder or anywhere below one. */
  async function isInFolderScope(fileId: string): Promise<boolean> {
    if (folderIds.length === 0) return true
    const roots = await getScopeRoots()
    let level = [fileId]
    const seen = new Set<string>()
    for (let depth = 0; level.length && depth <= MAX_FOLDER_DEPTH; depth++) {
      const files = await Promise.all(level.map(async (id) => {
        seen.add(id)
        try {
          return await getFile(id)
        } catch (error) {
          // An inaccessible parent cannot establish that a file is in scope.
          console.warn(`[google-drive-mcp] can't check folder ancestry for ${id}:`,
            error instanceof Error ? error.message : error)
          return null
        }
      }))
      if (files.some((file) => file && roots.has(file.id))) return true
      level = [...new Set(files.flatMap((file) => file?.parents ?? []))].filter((id) => !seen.has(id))
    }
    return false
  }

  /**
   * Fetch a file, refusing it when it's outside the connection's limits.
   * "write" also enforces the ownership limit and protects the policy's own
   * folder from being renamed, moved or trashed.
   */
  async function checkFile(fileId: string, action: "read" | "write"): Promise<DriveFile> {
    const file = await getFile(fileId)
    if (file.driveId && !policy.includeSharedDrives) {
      throw new Error("This file is in a shared drive, which this connection can't reach")
    }
    if (!(await isInFolderScope(file.id))) {
      throw new Error("This file is outside this connection's folder allowlist")
    }
    if (action === "write") {
      if (folderIds.length && (await getScopeRoots()).has(file.id)) {
        throw new Error("This connection can't change an allowlisted folder itself")
      }
      if (policy.onlyOwnedFiles && !file.ownedByMe) {
        throw new Error(
          `"${file.name}" isn't owned by you, and this connection only changes files you own`
        )
      }
    }
    return file
  }

  /**
   * Check a destination folder for new or moved files. A single allowed
   * folder can be used as the default.
   */
  async function checkDestination(folderId: string | undefined): Promise<string[] | undefined> {
    if (!folderId && folderIds.length > 1) {
      throw new Error("Specify a destination inside one of the allowed folders")
    }
    const target = folderId || folderIds[0]
    if (!target) return undefined
    const folder = await checkFile(target, "read")
    if (folder.mimeType !== FOLDER_MIME) throw new Error(`"${folder.name}" is not a folder`)
    return [folder.id]
  }

  async function checkDownload(fileId: string): Promise<DriveFile> {
    const file = await checkFile(fileId, "read")
    if (file.mimeType === FOLDER_MIME) throw new Error("Folders cannot be downloaded as files")
    if (file.capabilities?.canDownload === false) throw new Error("Google has disabled downloading this file")
    if (Number(file.size ?? 0) > DRIVE_MAX_DOWNLOAD_BYTES) {
      throw new Error("File exceeds the 20 MB download limit")
    }
    return file
  }

  async function transferFile(req: Request, transfer: GoogleDriveTransfer): Promise<Response> {
    if (transfer.operation === "download") {
      const file = await checkDownload(transfer.fileId)
      const native = file.mimeType.startsWith(GOOGLE_APPS_PREFIX)
      const res = native
        ? await request(`${fileUrl(file.id)}/export`, {
          params: { mimeType: transfer.exportMimeType ?? "application/pdf" },
        })
        : await request(fileUrl(file.id), { params: { ...ALL_DRIVES, alt: "media" } })
      const bytes = await readTransferBytes(res, DRIVE_MAX_DOWNLOAD_BYTES)
      return new Response(bytes, { headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name).replace(/'/g, "%27")}`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      } })
    }
    const parents = await checkDestination(transfer.parentId)
    const bytes = await readTransferBytes(req, DRIVE_MAX_UPLOAD_BYTES)
    const boundary = `drive_${randomUUID()}`
    const body = new Uint8Array(Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
        JSON.stringify({ name: transfer.name, mimeType: transfer.mimeType, parents }) +
        `\r\n--${boundary}\r\nContent-Type: ${transfer.mimeType}\r\n\r\n`),
      bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]))
    const file = await api<DriveFile>("/files", {
      method: "POST", base: DRIVE_UPLOAD_BASE,
      params: { ...ALL_DRIVES, uploadType: "multipart", fields: FILE_FIELDS },
      contentType: `multipart/related; boundary=${boundary}`, body,
    })
    return Response.json(file, { headers: { "Cache-Control": "no-store" } })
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
    if (readOnly && !GOOGLE_DRIVE_READ_TOOLS.includes(name)) return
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
    "Search Google Drive. Returns file ids, names, types and links. " +
      "Trashed files are excluded unless includeTrashed is set." +
      (folderIds.length
        ? ` Only allowed folders and their contents are returned. Pass folderId to browse: ${folderIds.join(", ")}.`
        : "") +
      (policy.includeSharedDrives ? " Includes shared drives." : " Shared drives are not included."),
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
      if (folderId) await checkFile(folderId, "read")
      const clauses = [
        query ? `(${query})` : null,
        folderId ? `'${escapeQueryString(folderId)}' in parents` : null,
        includeTrashed ? null : "trashed = false",
      ].filter((c): c is string => c !== null)
      const params: Record<string, string> = {
        ...ALL_DRIVES,
        ...(policy.includeSharedDrives
          ? { includeItemsFromAllDrives: "true", corpora: "allDrives" }
          : { corpora: "user" }),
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
      let files = (data.files ?? []).filter((file) => policy.includeSharedDrives || !file.driveId)
      // Drive search can't filter by "anywhere under a folder", so filter
      // here for every scoped search, including queries with a parent filter.
      let omittedOutsideFolder = 0
      if (folderIds.length) {
        const inScope = await Promise.all(files.map((f) => isInFolderScope(f.id)))
        omittedOutsideFolder = inScope.filter((ok) => !ok).length
        files = files.filter((_, i) => inScope[i])
      }
      return {
        files,
        nextPageToken: data.nextPageToken,
        incompleteSearch: data.incompleteSearch || undefined,
        omittedOutsideFolder: omittedOutsideFolder || undefined,
      }
    }
  )

  register(
    "get_file",
    "Get a file's or folder's metadata: name, type, parent folders, owners, size, link.",
    { fileId: z.string() },
    async ({ fileId }) => {
      await checkFile(fileId, "read")
      return api(fileUrl(fileId), {
        params: {
          ...ALL_DRIVES,
          fields: `${FILE_FIELDS},createdTime,description,owners(displayName,emailAddress)`,
        },
      })
    }
  )

  register(
    "read_file",
    "Read a file's contents as text. Google Docs come back as Markdown, Sheets as CSV " +
      "(first sheet only) and Slides as plain text. Other files must be text (txt, md, csv, json, ...).",
    { fileId: z.string() },
    async ({ fileId }) => {
      const file = await checkFile(fileId, "read")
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
    "download_file",
    "Get a temporary URL to download a file into your local workspace, including binary files " +
      "(up to 20 MB). Fetch the URL with curl --fail --output <local-path>. " +
      "Google-native files default to PDF; choose exportMimeType for other formats.",
    driveDownloadSchema.shape,
    async (args) => {
      if (!getTransferUrl) throw new Error("File transfers are not configured on this server")
      const file = await checkDownload(args.fileId)
      return {
        url: await getTransferUrl({ operation: "download", ...args }),
        method: "GET", name: file.name,
        mimeType: file.mimeType.startsWith(GOOGLE_APPS_PREFIX) ? args.exportMimeType ?? "application/pdf" : file.mimeType,
        expiresInSeconds: DRIVE_TRANSFER_TTL_SECONDS, maxBytes: DRIVE_MAX_DOWNLOAD_BYTES,
      }
    }
  )

  register(
    "upload_file",
    "Get a temporary URL to upload a local file to Drive (up to 4 MB). " +
      "Send the raw bytes with curl --fail --upload-file <local-path> <url>. " +
      "Creates a new file, never overwrites an existing one; the HTTP response contains its metadata.",
    driveUploadSchema.shape,
    async (args) => {
      if (!getTransferUrl) throw new Error("File transfers are not configured on this server")
      const parents = await checkDestination(args.parentId)
      return {
        url: await getTransferUrl({ operation: "upload", ...args, parentId: parents?.[0] ?? "root" }),
        method: "PUT", expiresInSeconds: DRIVE_TRANSFER_TTL_SECONDS, maxBytes: DRIVE_MAX_UPLOAD_BYTES,
      }
    }
  )

  register(
    "create_folder",
    "Create a folder.",
    {
      name: z.string().min(1),
      parentId: z.string().optional().describe(DESTINATION_DESCRIPTION),
    },
    async ({ name, parentId }) =>
      api<DriveFile>("/files", {
        method: "POST",
        params: { ...ALL_DRIVES, fields: FILE_FIELDS },
        body: JSON.stringify({
          name,
          mimeType: FOLDER_MIME,
          parents: await checkDestination(parentId),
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
      parentId: z.string().optional().describe(DESTINATION_DESCRIPTION),
    },
    async ({ name, content, mimeType = "text/plain", convertTo, parentId }) => {
      const metadata = {
        name,
        mimeType: convertTo ? CONVERT_TARGETS[convertTo] : mimeType,
        parents: await checkDestination(parentId),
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
    async ({ fileId, name, parentId }) => {
      const source = await checkFile(fileId, "read")
      let parents = parentId ? await checkDestination(parentId) : undefined
      if (!parents && folderIds.length) {
        // Drive's default is every parent of the original; keep the copy
        // inside the folder limit instead.
        for (const parent of source.parents ?? []) {
          if (await isInFolderScope(parent)) {
            parents = await checkDestination(parent)
            break
          }
        }
        parents ??= await checkDestination(undefined)
      }
      return api<DriveFile>(`${fileUrl(fileId)}/copy`, {
        method: "POST",
        params: { ...ALL_DRIVES, fields: FILE_FIELDS },
        body: JSON.stringify({ name, parents }),
      })
    }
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
      const file = await checkFile(fileId, "write")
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
    async ({ fileId, name }) => {
      await checkFile(fileId, "write")
      return updateFile(fileId, { name })
    }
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
      const { parents = [] } = await checkFile(fileId, "write")
      const [destination] = (await checkDestination(newParentId))!
      const params: Record<string, string> = { addParents: destination }
      if (parents.length > 0) params.removeParents = parents.join(",")
      return updateFile(fileId, {}, params)
    }
  )

  register(
    "trash_file",
    "Move a file or folder (with its contents) to the trash. It is not deleted: " +
      "Google keeps it in the trash for 30 days, and it can be restored from there.",
    { fileId: z.string() },
    async ({ fileId }) => {
      await checkFile(fileId, "write")
      return updateFile(fileId, { trashed: true })
    }
  )

  return { server, transferFile }
}

/** Enforce limits on actual bytes even if Content-Length is missing or incorrect. */
async function readTransferBytes(message: Request | Response, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = message.body?.getReader()
  if (!reader) return new Uint8Array(0)
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    if (Number(message.headers.get("content-length")) > maxBytes) {
      throw new Error(`Transfer exceeds the ${maxBytes / 1024 / 1024} MB limit`)
    }
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) throw new Error(`Transfer exceeds the ${maxBytes / 1024 / 1024} MB limit`)
      chunks.push(value)
    }
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    return bytes
  } finally {
    await reader.cancel()
    reader.releaseLock()
  }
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
