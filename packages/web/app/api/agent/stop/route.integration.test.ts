import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest"
import type { Sandbox } from "@daytonaio/sdk"
import { createTestUser, databaseDescribe, deleteTestUser } from "@/lib/server/db-test-helpers"

const mocks = vi.hoisted(() => ({ userId: "", get: vi.fn(), snapshot: vi.fn(), cancel: vi.fn() }))
vi.mock("@daytonaio/sdk", () => ({ Daytona: class { get = mocks.get } }))
vi.mock("@/lib/agent-session", () => ({ snapshotBackgroundAgent: mocks.snapshot, cancelBackgroundAgent: mocks.cancel }))
vi.mock("@/lib/server/turn-secrets", () => ({ releaseTurnSecrets: async () => {} }))
vi.mock("@/lib/db/api-helpers", () => ({
  requireAuth: async () => ({ userId: mocks.userId }), isAuthError: () => false,
  badRequest: (error: string) => Response.json({ error }, { status: 400 }),
  internalError: () => Response.json({ error: "Stop failed" }, { status: 500 }),
  serverConfigError: () => Response.json({}, { status: 500 }),
}))
let prisma: typeof import("@/lib/db/prisma").prisma
let POST: typeof import("./route").POST
let meterAssistantTurn: typeof import("@/lib/server/token-metering").meterAssistantTurn

databaseDescribe("manual Stop billing on PostgreSQL", () => {
  beforeAll(async () => {
    const fixture = await createTestUser("stop-billing")
    prisma = fixture.prisma; mocks.userId = fixture.userId
    await prisma.user.update({ where: { id: mocks.userId }, data: { creditBalanceMicroUsd: 10_000_000n } })
    ;({ POST } = await import("./route"))
    ;({ meterAssistantTurn } = await import("@/lib/server/token-metering"))
  })
  afterAll(() => deleteTestUser(prisma, mocks.userId))
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })
  it("bills identical usage on ordinary and disk-full Stop, without charging a repeated meter twice", async () => {
    vi.stubEnv("DAYTONA_API_KEY", "test-only")
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const debited: bigint[] = []
    for (const diskFull of [false, true]) {
      const nativeSessionId = crypto.randomUUID()
      const assistantMessageId = crypto.randomUUID()
      const backgroundSessionId = crypto.randomUUID()
      const metadata = { usage: { pool: "shared", provider: "codex", model: "gpt-6.1-sol" } }
      const chat = await prisma.chat.create({ data: { userId: mocks.userId, repo: "__new__", agent: "codex", status: "running", sandboxId: "fixture",
        backgroundSessionId, activeAssistantMessageId: assistantMessageId, sessionId: nativeSessionId } })
      await prisma.message.create({ data: { id: assistantMessageId, chatId: chat.id, role: "assistant", content: "", timestamp: 1n, metadata } })
      const sandbox = {
        id: "fixture", state: "started", refreshData: async () => {},
        stop: vi.fn(async () => { sandbox.state = "stopped" }),
        process: { executeCommand: vi.fn(async () => ({ exitCode: 0, result: JSON.stringify({ entries: [{
          client: "codex", sessionId: nativeSessionId, model: "gpt-6.1-sol", provider: "openai",
          input: 1000, output: 100, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: 0.1, messageCount: 1,
        }] }) })) },
      }
      mocks.get.mockResolvedValue(sandbox)
      mocks.cancel.mockImplementation(async () => { if (diskFull) throw new Error("No space left on device") })
      mocks.snapshot.mockResolvedValue({ status: "completed", content: "Saved response", toolCalls: [], contentBlocks: [], sessionId: nativeSessionId,
        ...(diskFull ? { sandboxFailure: { kind: "disk-full", reason: "Sandbox disk is full", code: "SANDBOX_STORAGE_LOW" } } : {}) })
      const response = await POST(new Request("https://local/api/agent/stop", { method: "POST", body: JSON.stringify({ chatId: chat.id, backgroundSessionId, assistantMessageId }) }))
      expect(response.status).toBe(200)
      const usage = await prisma.tokenUsage.findMany({ where: { chatId: chat.id } })
      const ledger = await prisma.creditTransaction.findMany({ where: { chatId: chat.id, type: "debit" } })
      expect(usage).toHaveLength(1)
      expect(usage[0]).toMatchObject({ messageId: assistantMessageId, inputTokens: 1000, outputTokens: 100, pool: "shared", provider: "codex" })
      expect(ledger).toHaveLength(1)
      expect(ledger[0].amountMicroUsd).toBeLessThan(0n)
      debited.push(ledger[0].amountMicroUsd)
      if (!diskFull) {
        await meterAssistantTurn(sandbox as unknown as Sandbox, { userId: mocks.userId, chatId: chat.id, messageId: assistantMessageId, messageMetadata: metadata, agent: "codex", sessionId: nativeSessionId })
        expect(await prisma.tokenUsage.count({ where: { chatId: chat.id } })).toBe(1)
        expect(await prisma.creditTransaction.count({ where: { chatId: chat.id, type: "debit" } })).toBe(1)
      }
    }
    expect(debited[0]).toBe(debited[1])
  })
})
