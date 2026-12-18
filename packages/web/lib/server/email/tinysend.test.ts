import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { sendEmail, type TransactionalEmail } from "./tinysend"

const DEFAULT_FROM = "backgrounder-notifications@tinysend.com"

const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ id: "em_1" }), { status: 200 }))
const originalApiKey = process.env.TINYSEND_API_KEY
const originalFrom = process.env.TINYSEND_FROM

function email(overrides: Partial<TransactionalEmail> = {}): TransactionalEmail {
  return {
    to: "user@example.com",
    subject: "Run finished",
    html: "<p>done</p>",
    text: "done",
    ...overrides,
  }
}

function requestBody(): Record<string, unknown> {
  const call = fetchMock.mock.calls.at(-1)
  expect(call).toBeDefined()
  return JSON.parse(call![1]?.body as string) as Record<string, unknown>
}

beforeEach(() => {
  fetchMock.mockClear()
  vi.stubGlobal("fetch", fetchMock)
  process.env.TINYSEND_API_KEY = "sk_mbx_test"
  delete process.env.TINYSEND_FROM
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  if (originalApiKey === undefined) delete process.env.TINYSEND_API_KEY
  else process.env.TINYSEND_API_KEY = originalApiKey
  if (originalFrom === undefined) delete process.env.TINYSEND_FROM
  else process.env.TINYSEND_FROM = originalFrom
})

describe("sendEmail sender", () => {
  it("defaults the sender when TINYSEND_FROM is unset", async () => {
    const result = await sendEmail(email())
    expect(result).toEqual({ sent: true, id: "em_1" })
    expect(requestBody().from).toBe(DEFAULT_FROM)
  })

  it("uses TINYSEND_FROM when it is set", async () => {
    process.env.TINYSEND_FROM = "notifications@backgrounder.dev"
    await sendEmail(email())
    expect(requestBody().from).toBe("notifications@backgrounder.dev")
  })

  it("falls back to the default when TINYSEND_FROM is empty", async () => {
    process.env.TINYSEND_FROM = ""
    await sendEmail(email())
    expect(requestBody().from).toBe(DEFAULT_FROM)
  })
})

describe("sendEmail", () => {
  it("skips the request entirely without an API key", async () => {
    delete process.env.TINYSEND_API_KEY
    const result = await sendEmail(email())
    expect(result).toEqual({ sent: false, reason: "not_configured" })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("sends the payload and auth header", async () => {
    await sendEmail(email({ subject: "Hello", tag: "scheduled-run.failed", idempotencyKey: "key-1" }))
    const [url, init = {}] = fetchMock.mock.calls[0]
    expect(url).toBe("https://api.tinysend.com/v1/emails")
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer sk_mbx_test")
    expect((init.headers as Record<string, string>)["Idempotency-Key"]).toBe("key-1")
    const body = requestBody()
    expect(body.to).toBe("user@example.com")
    expect(body.subject).toBe("Hello")
    expect(body.tag).toBe("scheduled-run.failed")
  })

  it("throws with the provider's error detail on a non-2xx response", async () => {
    fetchMock.mockResolvedValueOnce(new Response("quota exceeded", { status: 402 }))
    await expect(sendEmail(email())).rejects.toThrow(/Tinysend responded 402: quota exceeded/)
  })
})
