import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  GOOGLE_DRIVE_POLICY_PRESETS,
  GOOGLE_DRIVE_TOOL_NAMES,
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

/** Drive API stub: records each request and answers from `respond`. */
let calls: DriveCall[]
let respond: (call: DriveCall) => unknown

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
      const result = respond(call)
      return new Response(typeof result === "string" ? result : JSON.stringify(result))
    })
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function rpc(policy: GoogleDriveToolPolicy, method: string, params: unknown = {}) {
  const res = await serveGoogleDriveMcp(
    new Request("https://app.test/api/mcp/google-drive", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    { policy, getAccessToken: async () => "google-token" }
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

describe("serveGoogleDriveMcp", () => {
  it("only lists the tools the policy allows", async () => {
    const readOnly = await rpc(GOOGLE_DRIVE_POLICY_PRESETS.readOnly, "tools/list")
    expect(readOnly.result?.tools?.map((t) => t.name)).toEqual([
      "search_files",
      "get_file",
      "read_file",
    ])

    const full = await rpc(GOOGLE_DRIVE_POLICY_PRESETS.full, "tools/list")
    expect(full.result?.tools?.map((t) => t.name)).toEqual([...GOOGLE_DRIVE_TOOL_NAMES])
  })

  it("refuses a tool outside the policy without calling Drive", async () => {
    const result = await callTool(GOOGLE_DRIVE_POLICY_PRESETS.readCreate, "trash_file", {
      fileId: "f1",
    })
    expect(result.isError).toBe(true)
    expect(calls).toEqual([])
  })

  it("trashes instead of deleting", async () => {
    respond = () => ({ id: "f1", name: "Notes", trashed: true })
    await callTool(GOOGLE_DRIVE_POLICY_PRESETS.full, "trash_file", { fileId: "f1" })

    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe("PATCH")
    expect(calls[0].url.pathname).toBe("/drive/v3/files/f1")
    expect(JSON.parse(calls[0].body!)).toEqual({ trashed: true })
  })

  it("searches a folder, skips the trash, and caps the page size by policy", async () => {
    respond = () => ({ files: [{ id: "f1", name: "Budget" }] })
    const result = await callTool(
      { ...GOOGLE_DRIVE_POLICY_PRESETS.readOnly, maxResults: 10 },
      "search_files",
      { query: "name contains 'budget'", folderId: "it's", maxResults: 50 }
    )

    expect(JSON.parse(result.content![0].text)).toEqual({ files: [{ id: "f1", name: "Budget" }] })
    const params = calls[0].url.searchParams
    expect(params.get("q")).toBe("(name contains 'budget') and 'it\\'s' in parents and trashed = false")
    expect(params.get("pageSize")).toBe("10")
    expect(params.get("supportsAllDrives")).toBe("true")
  })

  it("reads a Google Doc by exporting it as Markdown", async () => {
    respond = (call) =>
      call.url.pathname.endsWith("/export")
        ? "# Plan"
        : { id: "d1", name: "Plan", mimeType: "application/vnd.google-apps.document" }
    const result = await callTool(GOOGLE_DRIVE_POLICY_PRESETS.readOnly, "read_file", {
      fileId: "d1",
    })

    expect(JSON.parse(result.content![0].text)).toMatchObject({
      name: "Plan",
      format: "text/markdown",
      content: "# Plan",
    })
    expect(calls[1].url.searchParams.get("mimeType")).toBe("text/markdown")
  })

  it("refuses to read a binary file", async () => {
    respond = () => ({ id: "p1", name: "scan.pdf", mimeType: "application/pdf" })
    const result = await callTool(GOOGLE_DRIVE_POLICY_PRESETS.readOnly, "read_file", {
      fileId: "p1",
    })

    expect(result.isError).toBe(true)
    expect(calls).toHaveLength(1)
  })

  it("creates a Google Doc from Markdown with a multipart upload", async () => {
    respond = () => ({ id: "d2", name: "Summary" })
    await callTool(GOOGLE_DRIVE_POLICY_PRESETS.readCreate, "create_file", {
      name: "Summary",
      content: "# Hi",
      mimeType: "text/markdown",
      convertTo: "document",
      parentId: "folder-1",
    })

    const [call] = calls
    expect(call.url.pathname).toBe("/upload/drive/v3/files")
    expect(call.url.searchParams.get("uploadType")).toBe("multipart")
    expect(call.contentType).toMatch(/^multipart\/related; boundary=/)
    expect(call.body).toContain(
      JSON.stringify({
        name: "Summary",
        mimeType: "application/vnd.google-apps.document",
        parents: ["folder-1"],
      })
    )
    expect(call.body).toContain("Content-Type: text/markdown; charset=UTF-8\r\n\r\n# Hi")
  })

  it("moves a file out of its current folders", async () => {
    respond = (call) => (call.method === "GET" ? { id: "f1", parents: ["a", "b"] } : { id: "f1" })
    await callTool(GOOGLE_DRIVE_POLICY_PRESETS.full, "move_file", {
      fileId: "f1",
      newParentId: "c",
    })

    const params = calls[1].url.searchParams
    expect(calls[1].method).toBe("PATCH")
    expect(params.get("addParents")).toBe("c")
    expect(params.get("removeParents")).toBe("a,b")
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
