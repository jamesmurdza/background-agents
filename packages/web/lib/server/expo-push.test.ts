import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    pushSubscription: {
      findMany: vi.fn(),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  },
}))

import { prisma } from "@/lib/db/prisma"
import { sendExpoPushToUser } from "./expo-push"

const ORIGINAL_ENV = { ...process.env }
const fetchMock = vi.fn()

const subs = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `sub-${i}`, endpoint: `ExponentPushToken[tok${i}]` }))

const okResponse = (tickets: unknown[]) => ({ ok: true, status: 200, json: async () => ({ data: tickets }) })

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal("fetch", fetchMock)
  delete process.env.EXPO_ACCESS_TOKEN
})

afterEach(() => {
  vi.unstubAllGlobals()
  process.env = { ...ORIGINAL_ENV }
})

function mockSubs(n: number) {
  vi.mocked(prisma.pushSubscription.findMany).mockResolvedValue(
    subs(n) as unknown as Awaited<ReturnType<typeof prisma.pushSubscription.findMany>>
  )
}

describe("sendExpoPushToUser", () => {
  it("is a no-op when the user has no expo subscriptions", async () => {
    vi.mocked(prisma.pushSubscription.findMany).mockResolvedValue([])

    await sendExpoPushToUser("user-1", { title: "Agent finished" })

    expect(prisma.pushSubscription.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "user-1", kind: "expo" } })
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("posts one message per token to Expo with the chatId in data", async () => {
    mockSubs(2)
    fetchMock.mockResolvedValue(okResponse([{ status: "ok" }, { status: "ok" }]))

    await sendExpoPushToUser("user-1", { title: "Agent finished", body: "Open it", chatId: "chat-1" })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://exp.host/--/api/v2/push/send")
    expect(init.method).toBe("POST")
    expect(init.headers.Authorization).toBeUndefined()
    expect(JSON.parse(init.body)).toEqual([
      expect.objectContaining({ to: "ExponentPushToken[tok0]", title: "Agent finished", body: "Open it", data: { chatId: "chat-1" } }),
      expect.objectContaining({ to: "ExponentPushToken[tok1]", data: { chatId: "chat-1" } }),
    ])
    expect(prisma.pushSubscription.deleteMany).not.toHaveBeenCalled()
  })

  it("sends the access token when EXPO_ACCESS_TOKEN is set", async () => {
    process.env.EXPO_ACCESS_TOKEN = "secret"
    mockSubs(1)
    fetchMock.mockResolvedValue(okResponse([{ status: "ok" }]))

    await sendExpoPushToUser("user-1", { title: "t" })

    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer secret")
  })

  it("splits more than 100 tokens into batches of 100", async () => {
    mockSubs(250)
    fetchMock.mockImplementation(async (_url: string, init: { body: string }) =>
      okResponse(JSON.parse(init.body).map(() => ({ status: "ok" })))
    )

    await sendExpoPushToUser("user-1", { title: "t" })

    const sizes = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).length).sort((a, b) => b - a)
    expect(sizes).toEqual([100, 100, 50])
  })

  it("prunes only the tokens Expo reports as DeviceNotRegistered", async () => {
    mockSubs(3)
    fetchMock.mockResolvedValue(
      okResponse([
        { status: "ok" },
        { status: "error", details: { error: "DeviceNotRegistered" } },
        { status: "error", details: { error: "MessageRateExceeded" } },
      ])
    )

    await sendExpoPushToUser("user-1", { title: "t" })

    expect(prisma.pushSubscription.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["sub-1"] } } })
  })

  it("keeps subscriptions and doesn't throw when Expo answers with an error status", async () => {
    mockSubs(1)
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
    fetchMock.mockResolvedValue({ ok: false, status: 503, json: async () => ({}) })

    await expect(sendExpoPushToUser("user-1", { title: "t" })).resolves.toBeUndefined()

    expect(prisma.pushSubscription.deleteMany).not.toHaveBeenCalled()
    consoleError.mockRestore()
  })

  it("keeps subscriptions and doesn't throw when the request fails or times out", async () => {
    mockSubs(1)
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
    fetchMock.mockRejectedValue(new DOMException("timed out", "TimeoutError"))

    await expect(sendExpoPushToUser("user-1", { title: "t" })).resolves.toBeUndefined()

    expect(prisma.pushSubscription.deleteMany).not.toHaveBeenCalled()
    consoleError.mockRestore()
  })

  it("one failed batch doesn't stop the others from being pruned", async () => {
    mockSubs(150)
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
    fetchMock
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(okResponse([{ status: "error", details: { error: "DeviceNotRegistered" } }, ...Array(49).fill({ status: "ok" })]))

    await sendExpoPushToUser("user-1", { title: "t" })

    expect(prisma.pushSubscription.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["sub-100"] } } })
    consoleError.mockRestore()
  })
})
