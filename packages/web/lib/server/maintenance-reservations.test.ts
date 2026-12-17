import { beforeEach, describe, expect, it, vi } from "vitest"
const mocks = vi.hoisted(() => ({ prompts: vi.fn(), update: vi.fn() }))
vi.mock("@/lib/db/prisma", () => ({ prisma: { queuedPrompt: { findMany: mocks.prompts }, chat: { updateMany: mocks.update } } }))
import { recoverStaleClaims } from "./prompt-queue"
beforeEach(() => { vi.resetAllMocks(); mocks.prompts.mockResolvedValue([]); mocks.update.mockResolvedValue({ count: 2 }) })
describe("abandoned sandbox maintenance reservations", () => {
  it("recovers cleanup/replacement leases even without queued prompt rows", async () => {
    const cutoff = new Date(Date.now() - 7 * 60_000)
    expect(await recoverStaleClaims(cutoff)).toBe(2)
    expect(mocks.update).toHaveBeenCalledWith({
      where: {
        OR: [{ queueDispatchId: { startsWith: "cleanup:" } }, { queueDispatchId: { startsWith: "replace:" } }],
        lastActiveAt: { lt: cutoff }, status: { in: ["pending", "ready", "error"] }, backgroundSessionId: null, activeAssistantMessageId: null,
      },
      data: { queueDispatchId: null },
    })
  })
})
