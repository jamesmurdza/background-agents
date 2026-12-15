import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import {
  GMAIL_MCP_QUALIFIED_NAME,
  GMAIL_POLICY_PRESETS,
  GOOGLE_DRIVE_MCP_QUALIFIED_NAME,
  GOOGLE_DRIVE_OAUTH_SCOPE,
  GOOGLE_DRIVE_POLICY_PRESETS,
  GOOGLE_DRIVE_READONLY_OAUTH_SCOPE,
  type GoogleDriveToolPolicy,
} from "@background-agents/mcp"
import { getGoogleDriveProvider } from "@/lib/mcp/google-drive"
import { POST as attachGmail } from "../../chats/[chatId]/mcp-servers/gmail/route"
import { POST as attach } from "../../chats/[chatId]/mcp-servers/google-drive/route"
import { PATCH as update } from "../../chats/[chatId]/mcp-servers/[serverId]/route"
import { GET as accountStatus } from "../connect/google-drive/route"
import { GET as oauthCallback } from "../connect/google-drive/callback/route"
import { POST as mcp } from "./route"

const { db, state } = vi.hoisted(() => {
  const state = {
    toolPolicy: null as import("@background-agents/mcp").GoogleDriveToolPolicy | null,
    credential: { refreshTokenEncrypted: "fixture", scope: "" },
  }
  const db = {
    chat: { findUnique: vi.fn(async () => ({ userId: "user-1" })) },
    mcpCredential: {
      findUnique: vi.fn(async () => state.credential),
      upsert: vi.fn(async ({ update }) => { state.credential = update }),
    },
    mcpServerConnection: {
      upsert: vi.fn(async ({ create }) => {
        state.toolPolicy = create.toolPolicy
        return { id: "drive-1" }
      }),
      update: vi.fn(async ({ data }) => { state.toolPolicy = data.toolPolicy }),
      findUnique: vi.fn(async () => ({
        chatId: "chat-1",
        qualifiedName: "google/drive",
        status: "connected",
        toolPolicy: state.toolPolicy,
        chat: { user: { id: "user-1", mcpCredentials: [state.credential] } },
      })),
    },
  }
  return { db, state }
})

vi.mock("@/lib/db/prisma", () => ({ prisma: db }))
vi.mock("@/lib/auth", () => ({ authOptions: {} }))
vi.mock("next-auth", () => ({ getServerSession: async () => ({ user: { id: "user-1" } }) }))

const READ = ["search_files", "get_file", "read_file"] as const
const CREATE = ["create_folder", "create_file", "copy_file"] as const
const MODIFY = ["update_file_content", "rename_file", "move_file", "trash_file"] as const
const CONNECTIONS_URL = "https://app.test/api/chats/chat-1/mcp-servers"

function save(policy: GoogleDriveToolPolicy) {
  return update(new Request(`${CONNECTIONS_URL}/drive-1`, {
    method: "PATCH",
    body: JSON.stringify({ toolPolicy: policy }),
  }), { params: Promise.resolve({ chatId: "chat-1", serverId: "drive-1" }) })
}

async function rpc(bearer: string, method: string, params?: unknown) {
  const res = await mcp(new Request("https://app.test/api/mcp/google-drive", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${bearer}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }))
  expect(res.status).toBe(200)
  const { result } = await res.json()
  return result
}

async function listTools(bearer: string) {
  const result = await rpc(bearer, "tools/list")
  return result.tools.map(({ name }: { name: string }) => name)
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv("GOOGLE_CLIENT_ID", "test-client")
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "test-client-fixture")
  vi.stubEnv("GOOGLE_DRIVE_MCP_JWT_SECRET", "test-signing-fixture")
  state.toolPolicy = null
  state.credential = { refreshTokenEncrypted: "fixture", scope: GOOGLE_DRIVE_OAUTH_SCOPE }
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe("Google MCP attachment to an existing chat", () => {
  it.each([
    ["gmail", attachGmail, GMAIL_MCP_QUALIFIED_NAME, GMAIL_POLICY_PRESETS.readDraft],
    ["google-drive", attach, GOOGLE_DRIVE_MCP_QUALIFIED_NAME, GOOGLE_DRIVE_POLICY_PRESETS.readCreate],
  ] as const)("attaches %s with an empty request stream", async (path, post, qualifiedName, toolPolicy) => {
    const request = new NextRequest(`${CONNECTIONS_URL}/${path}`, {
      method: "POST",
      body: new Uint8Array(0),
    })
    // Next.js can expose a stream even when the client sent no payload.
    expect(request.body).not.toBeNull()
    const res = await post(request, { params: Promise.resolve({ chatId: "chat-1" }) })

    expect(res.status).toBe(200)
    expect(db.mcpServerConnection.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ qualifiedName, toolPolicy }),
      update: expect.not.objectContaining({ toolPolicy: expect.anything() }),
    }))
  })

  it("rejects a nonempty, malformed policy body", async () => {
    const request = new NextRequest(`${CONNECTIONS_URL}/gmail`, { method: "POST", body: "{" })
    const res = await attachGmail(request, { params: Promise.resolve({ chatId: "chat-1" }) })

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "Invalid JSON body" })
    expect(db.mcpServerConnection.upsert).not.toHaveBeenCalled()
  })
})

describe("Google Drive permissions", () => {
  it("attaches a draft with its exact policy and picks up subsequent edits with the same bearer", async () => {
    const policy: GoogleDriveToolPolicy = { allowedTools: [...READ], allowedFolderIds: ["work", "team"] }
    const sendAttach = (toolPolicy: GoogleDriveToolPolicy) => attach(new Request(`${CONNECTIONS_URL}/google-drive`, {
      method: "POST",
      body: JSON.stringify({ toolPolicy }),
    }), { params: Promise.resolve({ chatId: "chat-1" }) })

    expect((await sendAttach({ ...policy, allowedFolderIds: [] })).status).toBe(400)
    expect(db.mcpServerConnection.upsert).not.toHaveBeenCalled()
    expect((await sendAttach(policy)).status).toBe(200)
    expect(db.mcpServerConnection.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ qualifiedName: GOOGLE_DRIVE_MCP_QUALIFIED_NAME, toolPolicy: policy }),
    }))

    const bearer = await getGoogleDriveProvider()!.signConnectionToken("drive-1")
    expect(await listTools(bearer)).toEqual(READ)
    for (const allowedTools of [[...READ, ...CREATE], [...READ, ...CREATE, ...MODIFY], ["read_file", "rename_file"]] as const) {
      const edited = { ...policy, allowedTools: [...allowedTools] }
      expect((await save(edited)).status).toBe(200)
      expect(state.toolPolicy).toEqual(edited)
      expect(await listTools(bearer)).toEqual(allowedTools)
    }
    expect((await save({ ...policy, allowedFolderIds: [] })).status).toBe(400)
    expect(await listTools(bearer)).toEqual(["read_file", "rename_file"])
    expect((await save(policy)).status).toBe(200)
    expect(await listTools(bearer)).toEqual(READ)
    expect(db.mcpCredential.upsert).not.toHaveBeenCalled()
  })

  it("applies a changed folder allowlist to the next read", async () => {
    const folderType = "application/vnd.google-apps.folder"
    const files: Record<string, unknown> = {
      work: { id: "work", mimeType: folderType },
      team: { id: "team", mimeType: folderType },
      archive: { id: "archive", mimeType: folderType, parents: ["work"] },
      plan: { id: "plan", name: "Plan", mimeType: "text/plain", parents: ["archive"] },
    }
    const drive = vi.fn(async (url: string) => {
      const request = new URL(url)
      if (request.hostname === "oauth2.googleapis.com") {
        return Response.json({ access_token: "fixture", expires_in: 3600 })
      }
      if (request.searchParams.get("alt") === "media") return new Response("Project plan")
      return Response.json(files[request.pathname.split("/").at(-1)!])
    })
    vi.stubGlobal("fetch", drive)

    const bearer = await getGoogleDriveProvider()!.signConnectionToken("drive-1")
    const readPlan = () => rpc(bearer, "tools/call", { name: "read_file", arguments: { fileId: "plan" } })
    expect((await save({ allowedTools: [...READ], allowedFolderIds: ["work", "team"] })).status).toBe(200)
    const allowed = await readPlan()
    expect(JSON.parse(allowed.content[0].text).content).toBe("Project plan")

    drive.mockClear()
    expect((await save({ allowedTools: [...READ], allowedFolderIds: ["team"] })).status).toBe(200)
    const blocked = await readPlan()
    expect(blocked.isError).toBe(true)
    expect(blocked.content[0].text).toContain("outside this connection's folder allowlist")
    expect(drive.mock.calls.some(([url]) => new URL(url).searchParams.has("alt"))).toBe(false)
  })

  it("uses the scope Google reports at consent and caps existing connections until writes are reauthorized", async () => {
    state.toolPolicy = { allowedTools: [...READ, ...CREATE, ...MODIFY] }
    const bearer = await getGoogleDriveProvider()!.signConnectionToken("drive-1")

    const initial = await (await accountStatus()).json()
    expect(initial.access).toBe("full")
    expect(await listTools(bearer)).toEqual([...READ, ...CREATE, ...MODIFY])

    for (const [url, scope, access, tools] of [
      [initial.readOnlyAuthUrl, GOOGLE_DRIVE_READONLY_OAUTH_SCOPE, "read", READ],
      [initial.authUrl, GOOGLE_DRIVE_OAUTH_SCOPE, "full", [...READ, ...CREATE, ...MODIFY]],
    ] as const) {
      const consent = new URL(url)
      expect(consent.searchParams.get("scope")).toBe(scope)
      const callback = new URL("https://app.test/api/mcp/connect/google-drive/callback")
      callback.searchParams.set("code", "fixture")
      callback.searchParams.set("state", consent.searchParams.get("state")!)
      vi.stubGlobal("fetch", vi.fn(async () => Response.json({ refresh_token: "fixture", scope })))

      const result = await oauthCallback(new NextRequest(callback))
      expect(await result.text()).toContain("Google Drive connected")
      expect((await (await accountStatus()).json()).access).toBe(access)
      expect(await listTools(bearer)).toEqual(tools)
    }
    expect(db.mcpServerConnection.update).not.toHaveBeenCalled()
  })
})
