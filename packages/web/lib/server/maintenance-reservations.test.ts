import { beforeEach, describe, expect, it, vi } from "vitest"
import { expiredMaintenanceLease, newMaintenanceLease } from "./maintenance-lease"
const mocks = vi.hoisted(() => ({ prompts: vi.fn(), update: vi.fn() }))
vi.mock("@/lib/db/prisma", () => ({ prisma: { queuedPrompt: { findMany: mocks.prompts }, chat: { updateMany: mocks.update } } }))
import { recoverStaleClaims } from "./prompt-queue"
beforeEach(() => { vi.resetAllMocks(); mocks.prompts.mockResolvedValue([]); mocks.update.mockResolvedValue({ count: 0 }).mockResolvedValueOnce({ count: 2 }) })
describe("server-clock maintenance leases", () => {
  it("records a server timestamp in an immutable claim ID", () => {
    const before = Date.now()
    const id = newMaintenanceLease("cleanup")
    expect(id).toMatch(/^cleanup:v1:\d{13}:/)
    expect(Number(id.split(":")[2])).toBeGreaterThanOrEqual(before)
    expect(Number(id.split(":")[2])).toBeLessThanOrEqual(Date.now())
  })
  it("recovers cleanup/replacement leases independently of client activity timestamps", async () => {
    const cutoff = new Date(Date.now() - 7 * 60_000)
    expect(await recoverStaleClaims(cutoff)).toBe(2)
    const query = mocks.update.mock.calls[0][0]
    expect(query.where).toMatchObject({ backgroundSessionId: null, activeAssistantMessageId: null })
    expect(query.data).toEqual({ queueDispatchId: null })
    expect(JSON.stringify(query)).not.toContain("lastActiveAt")
    const filter = expiredMaintenanceLease("cleanup", cutoff)
    expect(filter.OR?.[0]).toEqual({ queueDispatchId: { startsWith: "cleanup:v1:", lt: `cleanup:v1:${cutoff.getTime()}:` } })
    expect(filter.OR?.[1]).toMatchObject({ updatedAt: { lt: cutoff } })
  })
})
