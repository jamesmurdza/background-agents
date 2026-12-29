/**
 * Google Contacts MCP server, built per request from a connection's policy.
 *
 * Tools outside `policy.allowedTools` are never registered, so they're absent
 * from tools/list and calling them fails. The result cap is checked inside
 * each handler; a thrown error goes back to the agent as a tool error.
 *
 * Runs stateless: every HTTP request gets a fresh server + transport, so a
 * policy change applies to the very next tool call.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { z } from "zod"
import { PEOPLE_API_BASE } from "./constants"
import type { GoogleContactsToolName, GoogleContactsToolPolicy } from "./policy"

export interface ServeGoogleContactsMcpOptions {
  policy: GoogleContactsToolPolicy
  /** Called lazily, only when a tool actually hits the People API. */
  getAccessToken: () => Promise<string>
}

interface PersonField {
  value?: string
  type?: string
  metadata?: { primary?: boolean }
}

interface Person {
  resourceName: string
  names?: { displayName?: string; givenName?: string; familyName?: string }[]
  emailAddresses?: PersonField[]
  phoneNumbers?: PersonField[]
  organizations?: { name?: string; title?: string }[]
  addresses?: { formattedValue?: string; type?: string }[]
  biographies?: { value?: string }[]
  birthdays?: { text?: string; date?: { year?: number; month?: number; day?: number } }[]
  urls?: PersonField[]
}

const DEFAULT_MAX_RESULTS = 20
/** people:searchContacts rejects a pageSize above 30. */
const SEARCH_PAGE_SIZE_LIMIT = 30

const SUMMARY_FIELDS = "names,emailAddresses,phoneNumbers,organizations"
const DETAIL_FIELDS = `${SUMMARY_FIELDS},addresses,biographies,birthdays,urls`

export async function serveGoogleContactsMcp(
  req: Request,
  options: ServeGoogleContactsMcpOptions
): Promise<Response> {
  const server = createGoogleContactsMcpServer(options)
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
  })
  await server.connect(transport)
  return transport.handleRequest(req)
}

function createGoogleContactsMcpServer({
  policy,
  getAccessToken,
}: ServeGoogleContactsMcpOptions): McpServer {
  const server = new McpServer({ name: "google-contacts", version: "0.1.0" })

  async function people<T>(path: string): Promise<T> {
    const res = await fetch(`${PEOPLE_API_BASE}${path}`, {
      headers: { Authorization: `Bearer ${await getAccessToken()}` },
    })
    if (!res.ok) {
      const body = await res.text().catch(() => "")
      throw new Error(`People API ${res.status}: ${body}`)
    }
    const text = await res.text()
    return (text ? JSON.parse(text) : {}) as T
  }

  function limit(requested: number | undefined): number {
    return Math.min(
      requested ?? DEFAULT_MAX_RESULTS,
      policy.maxResults ?? Number.POSITIVE_INFINITY
    )
  }

  function register<Shape extends z.ZodRawShape>(
    name: GoogleContactsToolName,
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
          `[google-contacts-mcp] ${name} failed:`,
          error instanceof Error ? error.message : error
        )
        throw error
      }
    })
  }

  register(
    "search_contacts",
    "Search the user's contacts by name, email, phone or organization (prefix match).",
    {
      query: z.string().min(1).describe("e.g. 'alice' or 'alice@example.com'"),
      maxResults: z.number().int().min(1).max(SEARCH_PAGE_SIZE_LIMIT).optional(),
    },
    async ({ query, maxResults }) => {
      const params = new URLSearchParams({
        query,
        readMask: SUMMARY_FIELDS,
        pageSize: String(Math.min(limit(maxResults), SEARCH_PAGE_SIZE_LIMIT)),
      })
      const data = await people<{ results?: { person: Person }[] }>(
        `/people:searchContacts?${params}`
      )
      return (data.results ?? []).map((r) => summarizePerson(r.person))
    }
  )

  register(
    "list_contacts",
    "List the user's contacts, sorted by last modified. Pass nextPageToken to continue.",
    {
      maxResults: z.number().int().min(1).max(100).optional(),
      pageToken: z.string().optional(),
    },
    async ({ maxResults, pageToken }) => {
      const params = new URLSearchParams({
        personFields: SUMMARY_FIELDS,
        pageSize: String(limit(maxResults)),
        sortOrder: "LAST_MODIFIED_DESCENDING",
      })
      if (pageToken) params.set("pageToken", pageToken)
      const data = await people<{ connections?: Person[]; nextPageToken?: string }>(
        `/people/me/connections?${params}`
      )
      return {
        contacts: (data.connections ?? []).map(summarizePerson),
        nextPageToken: data.nextPageToken,
      }
    }
  )

  register(
    "get_contact",
    "Read one contact's details (from its resourceName, e.g. 'people/c123').",
    {
      resourceName: z
        .string()
        .regex(/^people\/[\w-]+$/, "Expected a resourceName like 'people/c123'"),
    },
    async ({ resourceName }) => {
      const params = new URLSearchParams({ personFields: DETAIL_FIELDS })
      const person = await people<Person>(`/${resourceName}?${params}`)
      return {
        ...summarizePerson(person),
        addresses: person.addresses?.map((a) => ({ value: a.formattedValue, type: a.type })),
        biography: person.biographies?.[0]?.value,
        birthday: formatBirthday(person.birthdays?.[0]),
        urls: person.urls?.map((u) => ({ value: u.value, type: u.type })),
      }
    }
  )

  return server
}

function summarizePerson(person: Person) {
  const values = (fields: PersonField[] | undefined) =>
    fields?.map((f) => ({ value: f.value, type: f.type }))
  const org = person.organizations?.[0]
  return {
    resourceName: person.resourceName,
    name: person.names?.[0]?.displayName,
    emails: values(person.emailAddresses),
    phones: values(person.phoneNumbers),
    organization: org ? { name: org.name, title: org.title } : undefined,
  }
}

function formatBirthday(birthday: NonNullable<Person["birthdays"]>[number] | undefined) {
  if (!birthday) return undefined
  if (birthday.text) return birthday.text
  const { year, month, day } = birthday.date ?? {}
  if (!month || !day) return undefined
  const md = `${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
  return year ? `${year}-${md}` : md
}
