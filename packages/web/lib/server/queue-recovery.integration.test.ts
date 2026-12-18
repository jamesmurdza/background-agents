import { afterAll, beforeAll, expect, it } from "vitest"
import { createTestUser, databaseDescribe, deleteTestUser } from "./db-test-helpers"

type Database = typeof import("@/lib/db/prisma").prisma
type Queue = typeof import("./prompt-queue")
type Recovery = typeof import("./queue-recovery")
let prisma: Database
let queue: Queue
let recovery: Recovery
let userId: string
const run = crypto.randomUUID()

databaseDescribe("explicit terminal queue recovery on a real database", () => {
  beforeAll(async () => {
    ;({ prisma, userId } = await createTestUser("queue-recovery"))
    queue = await import("./prompt-queue")
    recovery = await import("./queue-recovery")
  })
  afterAll(() => deleteTestUser(prisma, userId))
  async function failedChat(confirmed: boolean | null = true) {
    const chat = await prisma.chat.create({ data: { userId, repo: "__new__", status: "error" } })
    const assistantMessageId = `failed-${crypto.randomUUID()}`
    await prisma.message.create({ data: { id: assistantMessageId, chatId: chat.id, role: "assistant", content: "", timestamp: 1n,
      ...(confirmed === null ? {} : { metadata: { turnFinalization: {
        state: "error", executionStopped: confirmed, backgroundSessionId: "old-job", assistantMessageId, reason: "Provider unavailable",
      } } }),
    } })
    await prisma.message.create({ data: { id: `${assistantMessageId}:error`, chatId: chat.id, role: "assistant", content: "Agent stopped", isError: true, timestamp: 2n } })
    const first = await queue.enqueuePrompt(chat.id, { clientId: crypto.randomUUID(), content: "Next one", agent: "eliza", model: "eliza-classic-1.0" })
    const second = await queue.enqueuePrompt(chat.id, { clientId: crypto.randomUUID(), content: "Next two", agent: "eliza", model: "eliza-classic-1.0" })
    const observed = await prisma.chat.findUniqueOrThrow({ where: { id: chat.id } })
    return { ...observed, assistantMessageId, first, second }
  }
  it("releases expired cleanup leases while preserving live reservations and queue settings", async () => {
    const old = new Date(Date.now() - 8 * 60_000)
    const create = (lease: string, lastActiveAt: Date, queuePaused: boolean) => prisma.chat.create({
      data: { userId, repo: "__new__", status: "ready", queueDispatchId: lease, lastActiveAt, updatedAt: lastActiveAt, queuePaused },
    })
    const stale = await create("cleanup:dead", old, false)
    const paused = await create("replace:dead", old, true)
    const live = await create("cleanup:live", new Date(), false)
    await queue.recoverStaleClaims(new Date(Date.now() - 7 * 60_000))
    const [a, b, c] = await Promise.all([stale, paused, live].map((chat) => prisma.chat.findUniqueOrThrow({ where: { id: chat.id } })))
    expect(a.queueDispatchId).toBeNull()
    expect(a.queuePaused).toBe(false)
    expect(b.queueDispatchId).toBeNull()
    expect(b.queuePaused).toBe(true)
    expect(c.queueDispatchId).toBe("cleanup:live")
  })
  it("unblocks dead creators without touching live creators or active executions", async () => {
    const old = new Date(Date.now() - 8 * 60_000)
    const create = (status: string, claimedAt: Date, backgroundSessionId: string | null = null) => prisma.chat.create({ data: {
      userId, repo: "__new__", status, sandboxCreationClaimId: crypto.randomUUID(), sandboxCreationClaimedAt: claimedAt, backgroundSessionId, queuePaused: true,
    } })
    const dead = await create("creating", old)
    const live = await create("creating", new Date())
    const active = await create("running", old, "active-session")
    await queue.recoverStaleClaims(new Date(Date.now() - 7 * 60_000))
    const [a, b, c] = await Promise.all([dead, live, active].map((row) => prisma.chat.findUniqueOrThrow({ where: { id: row.id } })))
    expect(a).toMatchObject({ status: "ready", sandboxCreationClaimId: null, sandboxCreationClaimedAt: null, queuePaused: true })
    expect(b.sandboxCreationClaimId).toBe(live.sandboxCreationClaimId)
    expect(c).toMatchObject({ status: "running", backgroundSessionId: "active-session", sandboxCreationClaimId: active.sandboxCreationClaimId })
  })
  it("uses the embedded server lease clock even if PATCH activity moves to the past or future", async () => {
    const oldStamp = Date.now() - 8 * 60_000
    const freshStamp = Date.now()
    const stale = await prisma.chat.create({ data: { userId, repo: "__new__", status: "ready", queueDispatchId: `cleanup:v1:${oldStamp}:old`, lastActiveAt: new Date(Date.now() + 86_400_000) } })
    const live = await prisma.chat.create({ data: { userId, repo: "__new__", status: "ready", queueDispatchId: `cleanup:v1:${freshStamp}:live`, lastActiveAt: new Date(0) } })
    await queue.recoverStaleClaims(new Date(Date.now() - 7 * 60_000))
    expect((await prisma.chat.findUniqueOrThrow({ where: { id: stale.id } })).queueDispatchId).toBeNull()
    expect((await prisma.chat.findUniqueOrThrow({ where: { id: live.id } })).queueDispatchId).toBe(`cleanup:v1:${freshStamp}:live`)
  })
  it("continues only remaining FIFO items and ignores repeated/stale clicks", async () => {
    const chat = await failedChat()
    const intent = { updatedAt: chat.updatedAt.getTime(), assistantMessageId: chat.assistantMessageId }
    expect(await recovery.recoverTerminalQueue(chat.id, intent)).toBe(true)
    expect(await recovery.recoverTerminalQueue(chat.id, intent)).toBe(false)
    const claims = await Promise.all([queue.claimNextPrompt(chat.id), queue.claimNextPrompt(chat.id)])
    expect(claims.filter(Boolean).map((item) => item!.id)).toEqual([chat.first.id])
    expect(await recovery.recoverTerminalQueue(chat.id, intent)).toBe(false)
    expect((await prisma.queuedPrompt.findUniqueOrThrow({ where: { id: chat.second.id } })).status).toBe("queued")
    expect(await prisma.message.count({ where: { chatId: chat.id } })).toBe(2)
  })
  it.each([false, null])("rejects unconfirmed or legacy terminal state (%s)", async (confirmed) => {
    const chat = await failedChat(confirmed)
    expect(await recovery.recoverTerminalQueue(chat.id, { updatedAt: chat.updatedAt.getTime(), assistantMessageId: chat.assistantMessageId })).toBe(false)
    expect(await queue.claimNextPrompt(chat.id)).toBeNull()
  })
  it("serializes simultaneous recovery clicks with a competing dispatcher", async () => {
    const chat = await failedChat()
    const intent = { updatedAt: chat.updatedAt.getTime(), assistantMessageId: chat.assistantMessageId }
    const [firstRecovery, secondRecovery, firstClaim] = await Promise.all([
      recovery.recoverTerminalQueue(chat.id, intent), recovery.recoverTerminalQueue(chat.id, intent), queue.claimNextPrompt(chat.id),
    ])
    expect([firstRecovery, secondRecovery].filter(Boolean)).toHaveLength(1)
    const nextClaim = await queue.claimNextPrompt(chat.id)
    expect([firstClaim, nextClaim].filter(Boolean).map((item) => item!.id)).toEqual([chat.first.id])
  })
  it("rejects an outstanding dispatch row and mismatched terminal marker", async () => {
    const chat = await failedChat()
    const intent = { updatedAt: chat.updatedAt.getTime(), assistantMessageId: chat.assistantMessageId }
    await prisma.queuedPrompt.update({ where: { id: chat.first.id }, data: { status: "dispatching" } })
    expect(await recovery.recoverTerminalQueue(chat.id, intent)).toBe(false)
    await prisma.queuedPrompt.update({ where: { id: chat.first.id }, data: { status: "queued" } })
    await prisma.message.update({ where: { id: chat.assistantMessageId }, data: { metadata: { turnFinalization: {
      state: "error", executionStopped: true, backgroundSessionId: "old-job", assistantMessageId: "different-message",
    } } } })
    expect(await recovery.recoverTerminalQueue(chat.id, intent)).toBe(false)
  })
  it("does not use an older failed-turn marker after a newer unmarked assistant", async () => {
    const chat = await failedChat()
    await prisma.message.create({ data: { chatId: chat.id, role: "assistant", content: "Newer unconfirmed turn", timestamp: 3n } })
    expect(await recovery.readTerminalQueueRecovery(chat.id)).toBeNull()
    expect(await recovery.recoverTerminalQueue(chat.id, { updatedAt: chat.updatedAt.getTime(), assistantMessageId: chat.assistantMessageId })).toBe(false)
    expect(await queue.claimNextPrompt(chat.id)).toBeNull()
  })
  it("never treats a confirmed marker belonging to another chat as recovery permission", async () => {
    const donor = await failedChat()
    const target = await failedChat(null)
    expect(await recovery.readTerminalQueueRecovery(target.id)).toBeNull()
    expect(await recovery.recoverTerminalQueue(target.id, { updatedAt: target.updatedAt.getTime(), assistantMessageId: donor.assistantMessageId })).toBe(false)
    expect(await queue.claimNextPrompt(target.id)).toBeNull()
  })
  it.each(["backgroundSessionId", "activeAssistantMessageId", "queueDispatchId", "finalizationClaimId"] as const)("rejects an outstanding %s even when status says error", async (field) => {
    const chat = await failedChat()
    const current = await prisma.chat.update({ where: { id: chat.id }, data: { [field]: "owned" } })
    expect(await recovery.recoverTerminalQueue(chat.id, { updatedAt: current.updatedAt.getTime(), assistantMessageId: chat.assistantMessageId })).toBe(false)
  })
  it("rejects a stale client revision, a different failed assistant, and disconnected state", async () => {
    const chat = await failedChat()
    expect(await recovery.recoverTerminalQueue(chat.id, { updatedAt: chat.updatedAt.getTime() - 1, assistantMessageId: chat.assistantMessageId })).toBe(false)
    expect(await recovery.recoverTerminalQueue(chat.id, { updatedAt: chat.updatedAt.getTime(), assistantMessageId: "wrong" })).toBe(false)
    const disconnected = await prisma.chat.update({ where: { id: chat.id }, data: { status: "disconnected" } })
    expect(await recovery.recoverTerminalQueue(chat.id, { updatedAt: disconnected.updatedAt.getTime(), assistantMessageId: chat.assistantMessageId })).toBe(false)
  })
})
