import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest"
import type { Daytona } from "@daytonaio/sdk"
import { createTestUser, databaseDescribe, deleteTestUser } from "./server/db-test-helpers"

const mocks = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock("@background-agents/sandbox-secrets", () => ({ createSandbox: mocks.create }))
vi.mock("@background-agents/sandbox-image", () => ({ TOKSCALE_VERSION: "test", getActiveSnapshotName: async () => "snapshot" }))
let prisma: typeof import("@/lib/db/prisma").prisma
let ensureSandboxRunning: typeof import("./sandbox").ensureSandboxRunning
let userId: string
const sandboxes = new Map<string, ReturnType<typeof allocate>>()
const allocations: ReturnType<typeof allocate>[] = []
function allocate() {
  const id = crypto.randomUUID()
  return {
    id, state: "started",
    process: { executeCommand: vi.fn(async () => ({ exitCode: 0, result: "" })) },
    getPreviewLink: async () => ({ url: "https://4000.example.test" }),
    delete: vi.fn(async () => { sandboxes.delete(id) }),
  }
}
const daytona = { get: vi.fn(async (id: string) => {
  const sandbox = sandboxes.get(id)
  if (!sandbox) throw Object.assign(new Error("Missing"), { statusCode: 404 })
  return sandbox
}) } as unknown as Daytona

databaseDescribe("sandbox provisioning across concurrent requests", () => {
  beforeAll(async () => {
    ;({ prisma, userId } = await createTestUser("sandbox-creation"))
    ;({ ensureSandboxRunning } = await import("./sandbox"))
  })
  beforeEach(() => {
    sandboxes.clear(); allocations.length = 0; mocks.create.mockReset()
    mocks.create.mockImplementation(async () => {
      const sandbox = allocate(); sandboxes.set(sandbox.id, sandbox); allocations.push(sandbox)
      return sandbox
    })
  })
  afterAll(() => deleteTestUser(prisma, userId))
  const chat = () => prisma.chat.create({ data: { userId, repo: "__new__", branch: "agent/work", sessionId: "old-native", status: "ready" } })
  it("allocates once and shares the attached sandbox between simultaneous starts", async () => {
    const row = await chat()
    const options = { daytona, chat: row, userId, githubToken: null }
    let release!: () => void
    let entered!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    const allocating = new Promise<void>((resolve) => { entered = resolve })
    const allocateFirst = mocks.create.getMockImplementation()!
    mocks.create.mockImplementationOnce(async () => { entered(); await held; return allocateFirst() })
    const first = ensureSandboxRunning(options)
    await allocating
    const second = ensureSandboxRunning(options)
    await new Promise((resolve) => setTimeout(resolve, 30))
    release()
    const results = await Promise.all([first, second])
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(new Set(results.map((result) => result?.sandboxId)).size).toBe(1)
    expect(results.filter((result) => result?.createdSandbox)).toHaveLength(1)
    const saved = await prisma.chat.findUniqueOrThrow({ where: { id: row.id } })
    expect(saved).toMatchObject({ sandboxId: results[0]?.sandboxId, sessionId: null, sandboxCreationClaimId: null, sandboxCreationClaimedAt: null })
  })
  it("uses the current association when a stale request still points to a missing sandbox", async () => {
    const row = await chat()
    const existing = allocate(); sandboxes.set(existing.id, existing)
    await prisma.chat.update({ where: { id: row.id }, data: { sandboxId: existing.id, sessionId: null } })
    const result = await ensureSandboxRunning({ daytona, chat: { ...row, sandboxId: "expired" }, userId, githubToken: null })
    expect(result).toMatchObject({ sandboxId: existing.id, createdSandbox: false, resolvedSessionId: null })
    expect(mocks.create).not.toHaveBeenCalled()
  })
  it("deletes only its unattached allocation if ownership changes during setup", async () => {
    const row = await chat()
    mocks.create.mockImplementationOnce(async () => {
      const sandbox = allocate(); sandboxes.set(sandbox.id, sandbox); allocations.push(sandbox)
      await prisma.chat.update({ where: { id: row.id }, data: { sandboxId: "other-sandbox", sandboxCreationClaimId: "other-owner", sandboxCreationClaimedAt: new Date() } })
      return sandbox
    })
    await expect(ensureSandboxRunning({ daytona, chat: row, userId, githubToken: null })).rejects.toThrow("changed")
    expect(allocations[0].delete).toHaveBeenCalledOnce()
    expect(await prisma.chat.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ sandboxId: "other-sandbox", sandboxCreationClaimId: "other-owner" })
  })
  it("reclaims a dead creator only after the worker lifetime", async () => {
    const row = await chat()
    await prisma.chat.update({ where: { id: row.id }, data: { status: "creating", sandboxCreationClaimId: "dead-owner", sandboxCreationClaimedAt: new Date(Date.now() - 8 * 60_000) } })
    expect(await ensureSandboxRunning({ daytona, chat: row, userId, githubToken: null })).toMatchObject({ createdSandbox: true })
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(await prisma.chat.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: "ready", sandboxCreationClaimId: null, sandboxCreationClaimedAt: null })
  })
  it("preserves a send claim acquired while an auxiliary request is allocating", async () => {
    const row = await chat()
    mocks.create.mockImplementationOnce(async () => {
      await prisma.chat.update({ where: { id: row.id }, data: { status: "creating" } })
      const sandbox = allocate(); sandboxes.set(sandbox.id, sandbox); allocations.push(sandbox)
      return sandbox
    })
    expect(await ensureSandboxRunning({ daytona, chat: row, userId, githubToken: null })).toMatchObject({ createdSandbox: true })
    expect(await prisma.chat.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: "creating" })
  })
  it("releases a failed creator so a later request can retry", async () => {
    const row = await chat()
    mocks.create.mockRejectedValueOnce(new Error("Allocation failed"))
    await expect(ensureSandboxRunning({ daytona, chat: row, userId, githubToken: null })).rejects.toThrow("Allocation failed")
    expect(await prisma.chat.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ sandboxCreationClaimId: null, sandboxCreationClaimedAt: null })
    expect(await ensureSandboxRunning({ daytona, chat: row, userId, githubToken: null })).toMatchObject({ createdSandbox: true })
  })
})
