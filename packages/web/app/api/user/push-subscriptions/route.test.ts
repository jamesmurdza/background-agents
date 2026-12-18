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
      endpoint: "https://push.example/abc",
      keys: { p256dh: "p1", auth: "a1" },
    })

    expect(res.status).toBe(200)
    expect(prisma.pushSubscription.upsert).toHaveBeenCalledWith({
      where: { endpoint: "https://push.example/abc" },
      update: { userId: "user-1", kind: "web", p256dh: "p1", auth: "a1" },
      create: { userId: "user-1", kind: "web", endpoint: "https://push.example/abc", p256dh: "p1", auth: "a1" },
    })
  })

  it("rejects a missing endpoint", async () => {
    const res = await post({ keys: { p256dh: "p1", auth: "a1" } })
    expect(res.status).toBe(400)
    expect(prisma.pushSubscription.upsert).not.toHaveBeenCalled()
  })

  it("rejects a web subscription missing keys", async () => {
    const res = await post({ endpoint: "https://push.example/abc" })
    expect(res.status).toBe(400)
    expect(prisma.pushSubscription.upsert).not.toHaveBeenCalled()
  })

  it("401s when not signed in", async () => {
    vi.mocked(requireAuth).mockResolvedValue(Response.json({ error: "Unauthorized" }, { status: 401 }))
    const res = await post({ endpoint: "https://push.example/abc", keys: { p256dh: "p1", auth: "a1" } })
    expect(res.status).toBe(401)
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
})
