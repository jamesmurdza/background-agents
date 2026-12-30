import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { createTestUser, databaseDescribe, deleteTestUser } from "@/lib/server/db-test-helpers"

const mocks = vi.hoisted(() => ({ userId: "", start: vi.fn(async () => {}), upload: vi.fn() }))
vi.mock("@daytonaio/sdk", () => ({ Daytona: class { get = async (id: string) => ({ id }) } }))
vi.mock("@/lib/sandbox", () => ({ ensureSandboxStarted: mocks.start }))
vi.mock("@/lib/sandbox-files", () => ({ uploadFilesToSandbox: mocks.upload }))
vi.mock("@/lib/db/api-helpers", async (original) => ({
  ...await original<typeof import("@/lib/db/api-helpers")>(),
  requireAuth: async () => ({ userId: mocks.userId }),
}))

type Database = typeof import("@/lib/db/prisma").prisma
let prisma: Database
let route: typeof import("./route")

const file = new File(["png"], "shot.png", { type: "image/png" })
async function post(chatId: string, content: string, files = [file]) {
  const form = new FormData()
  form.append("payload", JSON.stringify({ clientId: crypto.randomUUID(), content, agent: "eliza", model: "eliza-classic-1.0" }))
  files.forEach((entry, i) => form.append(`file-${i}`, entry))
  const req = new NextRequest(`http://test/api/chats/${chatId}/queue`, { method: "POST", body: form })
  return route.POST(req, { params: Promise.resolve({ chatId }) })
}

databaseDescribe("queueing a prompt with attachments", () => {
  beforeAll(async () => {
    vi.stubEnv("DAYTONA_API_KEY", "test")
    ;({ prisma, userId: mocks.userId } = await createTestUser("queue-attachments"))
    route = await import("./route")
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    await deleteTestUser(prisma, mocks.userId)
  })
  beforeEach(() => mocks.upload.mockReset().mockResolvedValue(["/home/daytona/uploads/shot.png"]))
  const runningChat = () => prisma.chat.create({ data: { userId: mocks.userId, repo: "__new__", status: "running", sandboxId: "sandbox-1" } })

  it.each(["What is this?", ""])("saves where the files are with the text %j", async (content) => {
    const chat = await runningChat()
    const res = await post(chat.id, content)
    expect(res.status).toBe(201)
    expect((await res.json()).queuedMessage).toMatchObject({ content, uploadedFiles: ["/home/daytona/uploads/shot.png"] })
    expect(mocks.start).toHaveBeenCalled()
  })

  it("queues nothing when the upload fails or there is nothing to send", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const chat = await runningChat()
    mocks.upload.mockRejectedValueOnce(new Error("upload failed"))
    expect((await post(chat.id, "What is this?")).status).toBe(500)
    expect((await post(chat.id, "", [])).status).toBe(400)
    expect(await prisma.queuedPrompt.count({ where: { chatId: chat.id } })).toBe(0)
  })

  it("resumes a paused queue, unless Stop paused it during the upload", async () => {
    const chat = await runningChat()
    const paused = async () => (await prisma.chat.findUniqueOrThrow({ where: { id: chat.id } })).queuePaused
    mocks.upload.mockImplementationOnce(async () => {
      await prisma.chat.update({ where: { id: chat.id }, data: { queuePaused: true } })
      return ["/home/daytona/uploads/shot.png"]
    })
    await post(chat.id, "Sent just before Stop")
    expect(await paused()).toBe(true)
    await post(chat.id, "Sent after Stop")
    expect(await paused()).toBe(false)
  })
})
