import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  GOOGLE_CONTACTS_POLICY_PRESETS,
  GOOGLE_CONTACTS_TOOL_NAMES,
  parseGoogleContactsToolPolicy,
} from "./policy"
import { serveGoogleContactsMcp } from "./server"
import type { GoogleContactsToolPolicy } from "./policy"

let calls: URL[]
let respond: (url: URL) => unknown

beforeEach(() => {
  calls = []
  respond = () => ({})
  vi.spyOn(console, "warn").mockImplementation(() => {})
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer google-token")
      const url = new URL(input)
      calls.push(url)
      const result = respond(url)
      return result instanceof Response ? result : new Response(JSON.stringify(result))
    })
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function rpc(policy: GoogleContactsToolPolicy, method: string, params: unknown = {}) {
  const res = await serveGoogleContactsMcp(
    new Request("https://app.test/api/mcp/google-contacts", {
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

async function callTool(policy: GoogleContactsToolPolicy, name: string, args: unknown) {
  const { result } = await rpc(policy, "tools/call", { name, arguments: args })
  return result!
}

function resultJson(result: { content?: { text: string }[] }) {
  return JSON.parse(result.content![0].text)
}

const ALICE = {
  resourceName: "people/c1",
  names: [{ displayName: "Alice Smith" }],
  emailAddresses: [{ value: "alice@example.com", type: "work" }],
  organizations: [{ name: "Acme", title: "CTO" }],
}

describe("policy", () => {
  it("falls back to the read-only default for missing or invalid policies", () => {
    expect(parseGoogleContactsToolPolicy(null)).toEqual(GOOGLE_CONTACTS_POLICY_PRESETS.readOnly)
    expect(parseGoogleContactsToolPolicy({ allowedTools: ["delete_contact"] })).toEqual(
      GOOGLE_CONTACTS_POLICY_PRESETS.readOnly
    )
  })
})

describe("serveGoogleContactsMcp", () => {
  it("only lists the tools the policy allows", async () => {
    const all = await rpc(GOOGLE_CONTACTS_POLICY_PRESETS.readOnly, "tools/list")
    expect(all.result!.tools!.map((t) => t.name).sort()).toEqual(
      [...GOOGLE_CONTACTS_TOOL_NAMES].sort()
    )
    const lookup = await rpc(GOOGLE_CONTACTS_POLICY_PRESETS.lookupOnly, "tools/list")
    expect(lookup.result!.tools!.map((t) => t.name).sort()).toEqual(["get_contact", "search_contacts"])
  })

  it("refuses a tool outside the policy without calling Google", async () => {
    const result = await callTool(GOOGLE_CONTACTS_POLICY_PRESETS.lookupOnly, "list_contacts", {})
    expect(result.isError).toBe(true)
    expect(calls).toHaveLength(0)
  })

  it("searches contacts, capping page size at the policy and the API limit", async () => {
    respond = () => ({ results: [{ person: ALICE }] })
    const result = await callTool(
      { ...GOOGLE_CONTACTS_POLICY_PRESETS.readOnly, maxResults: 5 },
      "search_contacts",
      { query: "ali", maxResults: 25 }
    )
    expect(resultJson(result)).toEqual([
      {
        resourceName: "people/c1",
        name: "Alice Smith",
        emails: [{ value: "alice@example.com", type: "work" }],
        organization: { name: "Acme", title: "CTO" },
      },
    ])
    expect(calls[0].pathname).toBe("/v1/people:searchContacts")
    expect(calls[0].searchParams.get("query")).toBe("ali")
    expect(calls[0].searchParams.get("pageSize")).toBe("5")
  })

  it("lists contacts with paging", async () => {
    respond = () => ({ connections: [ALICE], nextPageToken: "next" })
    const result = await callTool(GOOGLE_CONTACTS_POLICY_PRESETS.readOnly, "list_contacts", {
      pageToken: "tok",
    })
    expect(resultJson(result).nextPageToken).toBe("next")
    expect(calls[0].pathname).toBe("/v1/people/me/connections")
    expect(calls[0].searchParams.get("pageToken")).toBe("tok")
    expect(calls[0].searchParams.get("pageSize")).toBe("20")
  })

  it("gets a contact's details", async () => {
    respond = () => ({ ...ALICE, birthdays: [{ date: { month: 3, day: 7 } }] })
    const result = await callTool(GOOGLE_CONTACTS_POLICY_PRESETS.readOnly, "get_contact", {
      resourceName: "people/c1",
    })
    expect(resultJson(result)).toMatchObject({ name: "Alice Smith", birthday: "03-07" })
    expect(calls[0].pathname).toBe("/v1/people/c1")
  })

  it("rejects resource names that could reach another endpoint", async () => {
    const result = await callTool(GOOGLE_CONTACTS_POLICY_PRESETS.readOnly, "get_contact", {
      resourceName: "people/me/connections",
    })
    expect(result.isError).toBe(true)
    expect(calls).toHaveLength(0)
  })

  it("returns People API failures as tool errors", async () => {
    respond = () => new Response("quota", { status: 429 })
    const result = await callTool(GOOGLE_CONTACTS_POLICY_PRESETS.readOnly, "search_contacts", {
      query: "a",
    })
    expect(result.isError).toBe(true)
    expect(result.content![0].text).toContain("People API 429")
  })
})
