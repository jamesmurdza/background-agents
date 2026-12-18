import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    pushSubscription: {
      findMany: vi.fn(),
      delete: vi.fn().mockResolvedValue(undefined),
    },
  },
}))

vi.mock("web-push", () => ({
  default: {
    setVapidDetails: vi.fn(),
    sendNotification: vi.fn(),
  },
}))

import { prisma } from "@/lib/db/prisma"
import webpush from "web-push"
import { sendWebPushToUser } from "./push"

const ORIGINAL_ENV = { ...process.env }

beforeEach(() => {
  vi.clearAllMocks()
  process.env.VAPID_PUBLIC_KEY = "public-key"
  process.env.VAPID_PRIVATE_KEY = "private-key"
})

afterEach(() => {
  process.env = { ...ORIGINAL_ENV }
})

describe("sendWebPushToUser", () => {
  it("is a no-op when VAPID keys aren't configured", async () => {
    delete process.env.VAPID_PUBLIC_KEY
    delete process.env.VAPID_PRIVATE_KEY

    await sendWebPushToUser("user-1", { title: "Agent finished" })

    expect(prisma.pushSubscription.findMany).not.toHaveBeenCalled()
    expect(webpush.sendNotification).not.toHaveBeenCalled()
  })

  it("is a no-op when the user has no web subscriptions", async () => {
    vi.mocked(prisma.pushSubscription.findMany).mockResolvedValue([])

    await sendWebPushToUser("user-1", { title: "Agent finished" })

    expect(webpush.sendNotification).not.toHaveBeenCalled()
  })

  it("sends to every subscription, with the payload JSON-encoded", async () => {
    vi.mocked(prisma.pushSubscription.findMany).mockResolvedValue([
      { id: "sub-1", endpoint: "https://push.example/1", p256dh: "p1", auth: "a1" },
      { id: "sub-2", endpoint: "https://push.example/2", p256dh: "p2", auth: "a2" },
    ] as unknown as Awaited<ReturnType<typeof prisma.pushSubscription.findMany>>)
    vi.mocked(webpush.sendNotification).mockResolvedValue(
      {} as unknown as Awaited<ReturnType<typeof webpush.sendNotification>>
    )

    await sendWebPushToUser("user-1", { title: "Agent finished", body: "done", chatId: "chat-1" })

    expect(webpush.sendNotification).toHaveBeenCalledTimes(2)
    expect(webpush.sendNotification).toHaveBeenCalledWith(
      { endpoint: "https://push.example/1", keys: { p256dh: "p1", auth: "a1" } },
      JSON.stringify({ title: "Agent finished", body: "done", chatId: "chat-1" }),
      { timeout: 10_000 }
    )
  })

  it("prunes a subscription the push service reports gone (410), but keeps sending to the others", async () => {
    vi.mocked(prisma.pushSubscription.findMany).mockResolvedValue([
      { id: "sub-dead", endpoint: "https://push.example/dead", p256dh: "p1", auth: "a1" },
      { id: "sub-alive", endpoint: "https://push.example/alive", p256dh: "p2", auth: "a2" },
    ] as unknown as Awaited<ReturnType<typeof prisma.pushSubscription.findMany>>)
    vi.mocked(webpush.sendNotification).mockImplementation(async (sub) => {
      if (sub.endpoint.endsWith("/dead")) {
        const err = Object.assign(new Error("gone"), { statusCode: 410 })
        throw err
      }
      return {} as unknown as Awaited<ReturnType<typeof webpush.sendNotification>>
    })

    await sendWebPushToUser("user-1", { title: "Agent finished" })

    expect(prisma.pushSubscription.delete).toHaveBeenCalledWith({ where: { id: "sub-dead" } })
    expect(webpush.sendNotification).toHaveBeenCalledTimes(2)
  })

  it("does not prune on a non-410/404 failure (transient error)", async () => {
    vi.mocked(prisma.pushSubscription.findMany).mockResolvedValue([
      { id: "sub-1", endpoint: "https://push.example/1", p256dh: "p1", auth: "a1" },
    ] as unknown as Awaited<ReturnType<typeof prisma.pushSubscription.findMany>>)
    vi.mocked(webpush.sendNotification).mockRejectedValue(
      Object.assign(new Error("server error"), { statusCode: 500 })
    )
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})

    await sendWebPushToUser("user-1", { title: "Agent finished" })

    expect(prisma.pushSubscription.delete).not.toHaveBeenCalled()
    expect(errorSpy).toHaveBeenCalled()
    errorSpy.mockRestore()
  })
})
