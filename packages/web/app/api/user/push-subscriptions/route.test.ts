import { describe, it, expect, vi, beforeEach } from "vitest"
import { NextRequest } from "next/server"

vi.mock("@/lib/db/api-helpers", () => ({
  requireAuth: vi.fn().mockResolvedValue({ userId: "user-1" }),
  isAuthError: (r: unknown) => r instanceof Response,
  badRequest: (message: string) => Response.json({ error: message }, { status: 400 }),
  forbidden: (message: string) => Response.json({ error: message }, { status: 403 }),
  internalError: () => Response.json({ error: "internal" }, { status: 500 }),
}))

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    pushSubscription: {
      upsert: vi.fn(),
      findUnique: vi.fn(),
      delete: vi.fn(),
    },
  },
}))

import { requireAuth } from "@/lib/db/api-helpers"
import { prisma } from "@/lib/db/prisma"
import { POST, DELETE } from "./route"

const post = (body: unknown) =>
  POST(new NextRequest("http://localhost/api/user/push-subscriptions", { method: "POST", body: JSON.stringify(body) }))

const del = (body: unknown) =>
  DELETE(new NextRequest("http://localhost/api/user/push-subscriptions", { method: "DELETE", body: JSON.stringify(body) }))

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(requireAuth).mockResolvedValue({ userId: "user-1" })
})

describe("POST /api/user/push-subscriptions", () => {
  it("upserts a web subscription keyed on endpoint", async () => {
    const res = await post({
      endpoint: "https://fcm.googleapis.com/fcm/send/abc",
      keys: { p256dh: "p1", auth: "a1" },
    })

    expect(res.status).toBe(200)
    expect(prisma.pushSubscription.upsert).toHaveBeenCalledWith({
      where: { endpoint: "https://fcm.googleapis.com/fcm/send/abc" },
      update: { userId: "user-1", kind: "web", p256dh: "p1", auth: "a1" },
      create: { userId: "user-1", kind: "web", endpoint: "https://fcm.googleapis.com/fcm/send/abc", p256dh: "p1", auth: "a1" },
    })
  })

  it("rejects a missing endpoint", async () => {
    const res = await post({ keys: { p256dh: "p1", auth: "a1" } })
    expect(res.status).toBe(400)
    expect(prisma.pushSubscription.upsert).not.toHaveBeenCalled()
  })

  it.each([
    ["null", null],
    ["an array", []],
    ["a string", "x"],
    ["a number", 42],
    ["a boolean", true],
  ])("rejects a %s body", async (_label, body) => {
    const res = await post(body)
    expect(res.status).toBe(400)
    expect(prisma.pushSubscription.upsert).not.toHaveBeenCalled()
  })

  it("rejects a web subscription missing keys", async () => {
    const res = await post({ endpoint: "https://fcm.googleapis.com/fcm/send/abc" })
    expect(res.status).toBe(400)
    expect(prisma.pushSubscription.upsert).not.toHaveBeenCalled()
  })

  it("401s when not signed in", async () => {
    vi.mocked(requireAuth).mockResolvedValue(Response.json({ error: "Unauthorized" }, { status: 401 }))
    const res = await post({ endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "p1", auth: "a1" } })
    expect(res.status).toBe(401)
  })

  it.each([
    "https://fcm.googleapis.com/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://web.push.apple.com/abc",
    "https://wns2-par02p.notify.windows.com/w/?token=abc",
  ])("accepts a known push service endpoint: %s", async (endpoint) => {
    const res = await post({ endpoint, keys: { p256dh: "p1", auth: "a1" } })
    expect(res.status).toBe(200)
  })

  it.each([
    ["plain http", "http://fcm.googleapis.com/fcm/send/abc"],
    ["an unknown host", "https://push.example/abc"],
    ["an internal address", "https://169.254.169.254/latest/meta-data"],
    ["a lookalike suffix", "https://evil-push.apple.com.attacker.io/abc"],
    ["a bare suffix domain", "https://push.apple.com.evil/abc"],
    ["a non-URL", "not a url"],
  ])("rejects %s", async (_label, endpoint) => {
    const res = await post({ endpoint, keys: { p256dh: "p1", auth: "a1" } })
    expect(res.status).toBe(400)
    expect(prisma.pushSubscription.upsert).not.toHaveBeenCalled()
  })
})

describe("POST /api/user/push-subscriptions (kind: expo)", () => {
  it("upserts an Expo push token with no keys", async () => {
    const res = await post({ kind: "expo", endpoint: "ExponentPushToken[abc-DEF_123]" })

    expect(res.status).toBe(200)
    expect(prisma.pushSubscription.upsert).toHaveBeenCalledWith({
      where: { endpoint: "ExponentPushToken[abc-DEF_123]" },
      update: { userId: "user-1", kind: "expo", p256dh: null, auth: null },
      create: { userId: "user-1", kind: "expo", endpoint: "ExponentPushToken[abc-DEF_123]", p256dh: null, auth: null },
    })
  })

  it("accepts the older ExpoPushToken prefix", async () => {
    const res = await post({ kind: "expo", endpoint: "ExpoPushToken[abc123]" })
    expect(res.status).toBe(200)
  })

  it.each([
    ["a URL", "https://exp.host/--/api/v2/push/send"],
    ["a web push endpoint", "https://fcm.googleapis.com/fcm/send/abc"],
    ["an empty token", "ExponentPushToken[]"],
    ["a malformed token", "ExponentPushToken[abc"],
    ["trailing junk", "ExponentPushToken[abc]x"],
    ["a wrong prefix", "FooPushToken[abc]"],
  ])("rejects %s as an Expo token", async (_label, endpoint) => {
    const res = await post({ kind: "expo", endpoint })
    expect(res.status).toBe(400)
    expect(prisma.pushSubscription.upsert).not.toHaveBeenCalled()
  })

  it("still requires a push-service URL and keys when kind is omitted", async () => {
    const res = await post({ endpoint: "ExponentPushToken[abc]", keys: { p256dh: "p1", auth: "a1" } })
    expect(res.status).toBe(400)
    expect(prisma.pushSubscription.upsert).not.toHaveBeenCalled()
  })
})

describe("DELETE /api/user/push-subscriptions", () => {
  it("deletes a subscription the caller owns", async () => {
    vi.mocked(prisma.pushSubscription.findUnique).mockResolvedValue(
      { userId: "user-1", endpoint: "https://push.example/abc" } as unknown as Awaited<
        ReturnType<typeof prisma.pushSubscription.findUnique>
      >
    )

    const res = await del({ endpoint: "https://push.example/abc" })

    expect(res.status).toBe(200)
    expect(prisma.pushSubscription.delete).toHaveBeenCalledWith({ where: { endpoint: "https://push.example/abc" } })
  })

  it("403s when the subscription belongs to someone else", async () => {
    vi.mocked(prisma.pushSubscription.findUnique).mockResolvedValue(
      { userId: "someone-else", endpoint: "https://push.example/abc" } as unknown as Awaited<
        ReturnType<typeof prisma.pushSubscription.findUnique>
      >
    )

    const res = await del({ endpoint: "https://push.example/abc" })

    expect(res.status).toBe(403)
    expect(prisma.pushSubscription.delete).not.toHaveBeenCalled()
  })

  it("treats deleting an already-gone subscription as success", async () => {
    vi.mocked(prisma.pushSubscription.findUnique).mockResolvedValue(null)

    const res = await del({ endpoint: "https://push.example/abc" })

    expect(res.status).toBe(200)
    expect(prisma.pushSubscription.delete).not.toHaveBeenCalled()
  })

  it("rejects a missing endpoint", async () => {
    const res = await del({})
    expect(res.status).toBe(400)
  })

  it.each([
    ["null", null],
    ["an array", []],
    ["a string", "x"],
    ["a number", 42],
    ["a boolean", true],
  ])("rejects a %s body", async (_label, body) => {
    const res = await del(body)
    expect(res.status).toBe(400)
    expect(prisma.pushSubscription.delete).not.toHaveBeenCalled()
  })
})
