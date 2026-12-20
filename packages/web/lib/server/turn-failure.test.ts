import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ metadata: {} as Record<string, unknown>, owned: true, update: vi.fn() }))
vi.mock("@/lib/db/prisma", () => {
  const tx = {
    chat: { updateMany: async () => ({ count: mocks.owned ? 1 : 0 }) },
    message: {
      findUnique: async () => ({ metadata: mocks.metadata }),
      findUniqueOrThrow: async () => ({ metadata: mocks.metadata }),
      update: mocks.update,
    },
  }
  return { prisma: { ...tx, $transaction: (run: (value: typeof tx) => unknown) => run(tx) } }
})
import { readTurnFailure, recordTurnFailure } from "./turn-failure"

const turn = { chatId: "chat", assistantMessageId: "reply", backgroundSessionId: "session" }
beforeEach(() => {
  mocks.metadata = {}; mocks.owned = true
  mocks.update.mockReset().mockImplementation(async ({ data }: { data: { metadata: Record<string, unknown> } }) => {
    mocks.metadata = data.metadata
  })
})

describe("durable failure codes", () => {
  it("preserves the first code and reason when another observer confirms the stop", async () => {
    await recordTurnFailure(turn, "claim", "Storage needs attention", false, "SANDBOX_STORAGE_LOW")
    await recordTurnFailure(turn, "claim", "A later generic failure", true)
    expect(await readTurnFailure(turn)).toMatchObject({ reason: "Storage needs attention", code: "SANDBOX_STORAGE_LOW", executionStopped: true })
  })
  it("marks new non-sandbox errors explicitly even when their text mentions storage", async () => {
    await recordTurnFailure(turn, "claim", "Provider says sandbox disk is full", true)
    expect(await readTurnFailure(turn)).toMatchObject({ code: "AGENT_ERROR" })
  })
  it("retains legacy uncoded history without inventing a classification", async () => {
    mocks.metadata = { turnFinalization: { state: "error", executionStopped: true, assistantMessageId: "reply", backgroundSessionId: "session", reason: "Sandbox disk is full" } }
    expect(await readTurnFailure(turn)).toMatchObject({ reason: "Sandbox disk is full" })
    expect((await readTurnFailure(turn))?.code).toBeUndefined()
  })
  it("does not persist a stale finalizer's failure code", async () => {
    mocks.owned = false
    expect(await recordTurnFailure(turn, "stale", "Old failure", true, "SANDBOX_UNAVAILABLE")).toBe(false)
    expect(mocks.update).not.toHaveBeenCalled()
  })
})
