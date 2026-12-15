import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  GOOGLE_DRIVE_POLICY_PRESETS,
  GOOGLE_DRIVE_TOOL_NAMES,
  parseDriveFolderId,
  parseGoogleDriveToolPolicy,
} from "./policy"
import { serveGoogleDriveMcp } from "./server"
import type { GoogleDriveToolPolicy } from "./policy"

interface DriveCall {
  method: string
  url: URL
  body: string | undefined
  contentType: string | null
}

const FOLDER = "application/vnd.google-apps.folder"

/**
 * A small Drive:
 *   root (My Drive)
 *   ├── work/            (folder)
 *   │   ├── plan         (Google Doc, owned by me)
 *   │   └── theirs.txt   (shared with me, owned by someone else)
 *   └── notes.txt
 *   team/                (folder in a shared drive)
 */
const FILES: Record<string, Record<string, unknown>> = {
  root: { id: "root-id", name: "My Drive", mimeType: FOLDER, ownedByMe: true },
  "root-id": { id: "root-id", name: "My Drive", mimeType: FOLDER, ownedByMe: true },
  work: { id: "work", name: "work", mimeType: FOLDER, parents: ["root-id"], ownedByMe: true },
  plan: {
    id: "plan",
    name: "Plan",
    mimeType: "application/vnd.google-apps.document",
    parents: ["work"],
    ownedByMe: true,
  },
  theirs: { id: "theirs", name: "theirs.txt", mimeType: "text/plain", parents: ["work"], ownedByMe: false },
  notes: { id: "notes", name: "notes.txt", mimeType: "text/plain", parents: ["root-id"], ownedByMe: true },
  scan: { id: "scan", name: "scan.pdf", mimeType: "application/pdf", parents: ["root-id"], ownedByMe: true },
  team: { id: "team", name: "team", mimeType: FOLDER, parents: ["drive-1"], driveId: "drive-1" },
}

/** Drive API stub: records each request; GETs of /files/<id> read FILES. */
let calls: DriveCall[]
let respond: (call: DriveCall) => unknown

/** Requests other than metadata lookups. */
function writes(): DriveCall[] {
  return calls.filter((c) => c.method !== "GET")
}

beforeEach(() => {
  calls = []
  respond = () => ({})
  vi.spyOn(console, "warn").mockImplementation(() => {})
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers)
      const call: DriveCall = {
        method: init.method ?? "GET",
        url: new URL(input),
        body: init.body as string | undefined,
        contentType: headers.get("content-type"),
      }
      expect(headers.get("authorization")).toBe("Bearer google-token")
      calls.push(call)
      const metadata = call.url.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/)
      if (call.method === "GET" && metadata && !call.url.searchParams.has("alt")) {
        const file = FILES[metadata[1]]
        return file
          ? new Response(JSON.stringify(file))
          : new Response("not found", { status: 404 })
      }
      const result = respond(call)
      return new Response(typeof result === "string" ? result : JSON.stringify(result))
    })
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function rpc(
  policy: GoogleDriveToolPolicy,
  method: string,
  params: unknown = {},
  { readOnly = false } = {}
) {
  const res = await serveGoogleDriveMcp(
    new Request("https://app.test/api/mcp/google-drive", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    { policy, getAccessToken: async () => "google-token", readOnly }
  )
  return (await res.json()) as {
    result?: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean }
    error?: unknown
  }
}

async function callTool(policy: GoogleDriveToolPolicy, name: string, args: unknown) {
  const { result } = await rpc(policy, "tools/call", { name, arguments: args })
  return result!
}

function resultJson(result: { content?: { text: string }[] }) {
  return JSON.parse(result.content![0].text)
}

const full = GOOGLE_DRIVE_POLICY_PRESETS.full
const inWork: GoogleDriveToolPolicy = { ...full, restrictToFolderId: "work" }

describe("serveGoogleDriveMcp", () => {
  it("only lists the tools the policy allows", async () => {
    const readOnly = await rpc(GOOGLE_DRIVE_POLICY_PRESETS.readOnly, "tools/list")
    expect(readOnly.result?.tools?.map((t) => t.name)).toEqual([
      "search_files",
      "get_file",
      "read_file",
    ])

    const all = await rpc(full, "tools/list")
    expect(all.result?.tools?.map((t) => t.name)).toEqual([...GOOGLE_DRIVE_TOOL_NAMES])
  })

  it("hides write tools on a read-only Google grant, whatever the policy says", async () => {
    const { result } = await rpc(full, "tools/list", {}, { readOnly: true })
    expect(result?.tools?.map((t) => t.name)).toEqual(["search_files", "get_file", "read_file"])
  })

  it("refuses a tool outside the policy without calling Drive", async () => {
    const result = await callTool(GOOGLE_DRIVE_POLICY_PRESETS.readCreate, "trash_file", {
      fileId: "notes",
    })
    expect(result.isError).toBe(true)
    expect(calls).toEqual([])
  })

  it("trashes instead of deleting", async () => {
    await callTool(full, "trash_file", { fileId: "notes" })

    expect(writes()).toHaveLength(1)
    expect(writes()[0].method).toBe("PATCH")
    expect(writes()[0].url.pathname).toBe("/drive/v3/files/notes")
    expect(JSON.parse(writes()[0].body!)).toEqual({ trashed: true })
  })

  it("searches a folder, skips the trash, and caps the page size by policy", async () => {
    respond = () => ({ files: [{ id: "plan", name: "Plan" }] })
    const result = await callTool(
      { ...GOOGLE_DRIVE_POLICY_PRESETS.readOnly, maxResults: 10 },
      "search_files",
      { query: "name contains 'plan'", folderId: "work", maxResults: 50 }
    )

    expect(resultJson(result)).toEqual({ files: [{ id: "plan", name: "Plan" }] })
    const params = calls.at(-1)!.url.searchParams
    expect(params.get("q")).toBe("(name contains 'plan') and 'work' in parents and trashed = false")
    expect(params.get("pageSize")).toBe("10")
    expect(params.get("corpora")).toBe("user")
  })

  it("escapes quotes in a folder id", async () => {
    FILES["it's"] = { id: "it's", name: "odd", mimeType: FOLDER, parents: ["root-id"] }
    await callTool(full, "search_files", { folderId: "it's" })
    delete FILES["it's"]

    expect(calls.at(-1)!.url.searchParams.get("q")).toBe("'it\\'s' in parents and trashed = false")
  })

  it("reads a Google Doc by exporting it as Markdown", async () => {
    respond = () => "# Plan"
    const result = await callTool(GOOGLE_DRIVE_POLICY_PRESETS.readOnly, "read_file", {
      fileId: "plan",
    })

    expect(resultJson(result)).toMatchObject({
      name: "Plan",
      format: "text/markdown",
      content: "# Plan",
    })
    expect(calls.at(-1)!.url.pathname).toBe("/drive/v3/files/plan/export")
    expect(calls.at(-1)!.url.searchParams.get("mimeType")).toBe("text/markdown")
  })

  it("refuses to read a binary file", async () => {
    const result = await callTool(GOOGLE_DRIVE_POLICY_PRESETS.readOnly, "read_file", {
      fileId: "scan",
    })

    expect(result.isError).toBe(true)
    expect(calls).toHaveLength(1)
  })

  it("creates a Google Doc from Markdown with a multipart upload", async () => {
    await callTool(GOOGLE_DRIVE_POLICY_PRESETS.readCreate, "create_file", {
      name: "Summary",
      content: "# Hi",
      mimeType: "text/markdown",
      convertTo: "document",
      parentId: "work",
    })

    const [call] = writes()
    expect(call.url.pathname).toBe("/upload/drive/v3/files")
    expect(call.url.searchParams.get("uploadType")).toBe("multipart")
    expect(call.contentType).toMatch(/^multipart\/related; boundary=/)
    expect(call.body).toContain(
      JSON.stringify({
        name: "Summary",
        mimeType: "application/vnd.google-apps.document",
        parents: ["work"],
      })
    )
    expect(call.body).toContain("Content-Type: text/markdown; charset=UTF-8\r\n\r\n# Hi")
  })

  it("moves a file out of its current folders", async () => {
    await callTool(full, "move_file", { fileId: "notes", newParentId: "work" })

    const params = writes()[0].url.searchParams
    expect(writes()[0].method).toBe("PATCH")
    expect(params.get("addParents")).toBe("work")
    expect(params.get("removeParents")).toBe("root-id")
  })

  describe("folder limit", () => {
    it("allows files anywhere under the folder", async () => {
      respond = () => "hello"
      const result = await callTool(inWork, "read_file", { fileId: "theirs" })
      expect(result.isError).toBeFalsy()
    })

    it("refuses files outside the folder", async () => {
      const read = await callTool(inWork, "read_file", { fileId: "notes" })
      expect(read.isError).toBe(true)
      expect(read.content![0].text).toContain("outside this connection's folder")

      const move = await callTool(inWork, "move_file", { fileId: "plan", newParentId: "root" })
      expect(move.isError).toBe(true)
      expect(writes()).toEqual([])
    })

    it("protects the folder itself", async () => {
      const result = await callTool(inWork, "trash_file", { fileId: "work" })
      expect(result.isError).toBe(true)
      expect(writes()).toEqual([])
    })

    it.each([undefined, ""])("uses the single allowed folder when the destination is %s", async (parentId) => {
      await callTool(inWork, "create_folder", { name: "Drafts", parentId })
      expect(JSON.parse(writes()[0].body!)).toEqual({
        name: "Drafts",
        mimeType: FOLDER,
        parents: ["work"],
      })
    })

    it("drops search results from outside the folder", async () => {
      respond = () => ({
        files: [
          { id: "plan", name: "Plan" },
          { id: "notes", name: "notes.txt" },
        ],
      })
      const result = await callTool(inWork, "search_files", { query: "name contains 'a'" })
      expect(resultJson(result)).toEqual({
        files: [{ id: "plan", name: "Plan" }],
        omittedOutsideFolder: 1,
      })
    })
  })

  describe("folder allowlist", () => {
    const policy: GoogleDriveToolPolicy = { ...full, allowedFolderIds: ["work", "team"], includeSharedDrives: true }

    it("keeps search and access within the allowed trees", async () => {
      respond = () => ({ files: [FILES.plan, FILES.team, FILES.notes] })
      const search = await callTool(policy, "search_files", {})
      expect(resultJson(search).files.map(({ id }: { id: string }) => id)).toEqual(["plan", "team"])

      respond = () => ({ files: [FILES.plan, FILES.notes] })
      const folderSearch = await callTool(policy, "search_files", { folderId: "work" })
      expect(resultJson(folderSearch).files.map(({ id }: { id: string }) => id)).toEqual(["plan"])

      const read = await callTool(policy, "get_file", { fileId: "notes" })
      expect(read.isError).toBe(true)
      expect(read.content?.[0].text).not.toContain("notes.txt")
      const blockedSharedDrive = await callTool({ ...policy, includeSharedDrives: false }, "get_file", { fileId: "team" })
      expect(blockedSharedDrive.isError).toBe(true)
    })

    it("checks write destinations and keeps copies inside the allowlist", async () => {
      const noDestination = await callTool(policy, "create_folder", { name: "Drafts" })
      const outsideDestination = await callTool(policy, "move_file", { fileId: "plan", newParentId: "root" })
      const protectedFolder = await callTool(policy, "trash_file", { fileId: "team" })
      expect(noDestination.isError).toBe(true)
      expect(outsideDestination.isError).toBe(true)
      expect(protectedFolder.isError).toBe(true)
      expect(writes()).toEqual([])

      await callTool(policy, "create_folder", { name: "Drafts", parentId: "team" })
      await callTool(policy, "copy_file", { fileId: "plan" })
      expect(writes().map((call) => JSON.parse(call.body!).parents)).toEqual([["team"], ["work"]])
    })
  })

  it("only changes files you own when onlyOwnedFiles is set", async () => {
    const policy = { ...full, onlyOwnedFiles: true }

    const theirs = await callTool(policy, "rename_file", { fileId: "theirs", name: "x" })
    expect(theirs.isError).toBe(true)
    expect(writes()).toEqual([])

    await callTool(policy, "rename_file", { fileId: "plan", name: "Plan v2" })
    expect(writes()).toHaveLength(1)
  })

  it("keeps out of shared drives unless includeSharedDrives is set", async () => {
    const blocked = await callTool(full, "create_folder", { name: "x", parentId: "team" })
    expect(blocked.isError).toBe(true)
    expect(blocked.content![0].text).toContain("shared drive")
    expect(writes()).toEqual([])

    respond = () => ({ files: [] })
    await callTool({ ...full, includeSharedDrives: true }, "search_files", { folderId: "team" })
    expect(calls.at(-1)!.url.searchParams.get("corpora")).toBe("allDrives")
    expect(calls.at(-1)!.url.searchParams.get("includeItemsFromAllDrives")).toBe("true")
  })
})

describe("parseGoogleDriveToolPolicy", () => {
  it("falls back to read-only for a missing or invalid policy", () => {
    expect(parseGoogleDriveToolPolicy(null)).toEqual(GOOGLE_DRIVE_POLICY_PRESETS.readOnly)
    expect(parseGoogleDriveToolPolicy({ allowedTools: ["delete_forever"] })).toEqual(
      GOOGLE_DRIVE_POLICY_PRESETS.readOnly
    )
  })
})

describe("parseDriveFolderId", () => {
  it("accepts folder URLs, id links and bare ids", () => {
    expect(parseDriveFolderId("https://drive.google.com/drive/folders/1AbC-_x?usp=sharing")).toBe("1AbC-_x")
    expect(parseDriveFolderId("https://drive.google.com/drive/u/1/folders/1AbC")).toBe("1AbC")
    expect(parseDriveFolderId("https://drive.google.com/open?id=1AbC")).toBe("1AbC")
    expect(parseDriveFolderId("  1AbC  ")).toBe("1AbC")
    expect(parseDriveFolderId("not a folder")).toBeNull()
  })
})
