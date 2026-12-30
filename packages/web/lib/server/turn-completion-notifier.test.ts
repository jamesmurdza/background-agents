import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    user: {
      findUnique: vi.fn(),
    },
  },
}))

vi.mock("./push", () => ({
  sendWebPushToUser: vi.fn(),
}))

vi.mock("./expo-push", () => ({
  sendExpoPushToUser: vi.fn(),
}))

import { prisma } from "@/lib/db/prisma"
import { sendWebPushToUser } from "./push"
import { sendExpoPushToUser } from "./expo-push"
import { notifyTurnCompletion } from "./turn-completion-notifier"

beforeEach(() => {
  vi.clearAllMocks()
})

describe("notifyTurnCompletion", () => {
  it("sends a push when notifyOnAgentFinished is on", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      settings: { notifyOnAgentFinished: true, notifyOnAgentCommitted: true },
    } as unknown as Awaited<ReturnType<typeof prisma.user.findUnique>>)

    await notifyTurnCompletion({
      userId: "user-1",
      chatId: "chat-1",
      chatName: "fix-bug",
      status: "completed",
    })

    expect(sendWebPushToUser).toHaveBeenCalledWith("user-1", {
      title: "Agent finished",
      body: '"fix-bug" finished its turn.',
      chatId: "chat-1",
    })
  })

  it("does not send when both notification settings are off", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      settings: { notifyOnAgentFinished: false, notifyOnAgentCommitted: false },
    } as unknown as Awaited<ReturnType<typeof prisma.user.findUnique>>)

    await notifyTurnCompletion({
      userId: "user-1",
      chatId: "chat-1",
      status: "completed",
      push: { branch: "main", commits: 1 },
    })

    expect(sendWebPushToUser).not.toHaveBeenCalled()
  })

  it("sends a commit-only push when notifyOnAgentFinished is off but a push happened and commit alerts are on", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      settings: { notifyOnAgentFinished: false, notifyOnAgentCommitted: true },
    } as unknown as Awaited<ReturnType<typeof prisma.user.findUnique>>)

    await notifyTurnCompletion({
      userId: "user-1",
      chatId: "chat-1",
      chatName: "fix-bug",
      status: "completed",
      push: { branch: "main", commits: 2, commitSha: "abc123" },
    })

    expect(sendWebPushToUser).toHaveBeenCalledWith("user-1", {
      title: "New push",
      body: '2 commits pushed to "fix-bug" (abc123)',
      chatId: "chat-1",
    })
  })

  it("defaults to DEFAULT_SETTINGS when the user has no settings row yet", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(
      { settings: null } as unknown as Awaited<ReturnType<typeof prisma.user.findUnique>>
    )

    await notifyTurnCompletion({ userId: "user-1", chatId: "chat-1", status: "completed" })

    // DEFAULT_SETTINGS.notifyOnAgentFinished is true, so this still sends.
    expect(sendWebPushToUser).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({ title: "Agent finished" })
    )
  })

  it("never throws — a failure to read settings is swallowed and logged", async () => {
    vi.mocked(prisma.user.findUnique).mockRejectedValue(new Error("db down"))
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})

    await expect(
      notifyTurnCompletion({ userId: "user-1", chatId: "chat-1", status: "completed" })
    ).resolves.toBeUndefined()

    expect(sendWebPushToUser).not.toHaveBeenCalled()
    expect(errorSpy).toHaveBeenCalled()
    errorSpy.mockRestore()
  })

  it("sends phones the chat name as the body", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      settings: { notifyOnAgentFinished: true, notifyOnAgentCommitted: true },
    } as unknown as Awaited<ReturnType<typeof prisma.user.findUnique>>)

    await notifyTurnCompletion({
      userId: "user-1",
      chatId: "chat-1",
      chatName: "fix-bug",
      status: "completed",
    })

    expect(sendExpoPushToUser).toHaveBeenCalledWith("user-1", {
      title: "Agent finished",
      body: "fix-bug",
      chatId: "chat-1",
    })
  })

  it("falls back to a generic body when the chat has no name", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      settings: { notifyOnAgentFinished: true, notifyOnAgentCommitted: true },
    } as unknown as Awaited<ReturnType<typeof prisma.user.findUnique>>)

    await notifyTurnCompletion({ userId: "user-1", chatId: "chat-1", chatName: "   ", status: "completed" })

    expect(sendExpoPushToUser).toHaveBeenCalledWith("user-1", {
      title: "Agent finished",
      body: "Open Backgrounder to see the result.",
      chatId: "chat-1",
    })
  })

  it("keeps commit details off phones and shortens very long chat names", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      settings: { notifyOnAgentFinished: true, notifyOnAgentCommitted: true },
    } as unknown as Awaited<ReturnType<typeof prisma.user.findUnique>>)

    await notifyTurnCompletion({
      userId: "user-1",
      chatId: "chat-1",
      chatName: "x".repeat(300),
      status: "completed",
      push: { repo: "acme/secret", branch: "fix", commits: 2, commitSha: "abc1234" },
    })

    const body = vi.mocked(sendExpoPushToUser).mock.calls.at(-1)?.[1].body ?? ""
    expect(body).toBe(`${"x".repeat(99)}…`)
    expect(body).not.toContain("acme/secret")
    expect(body).not.toContain("abc1234")
  })

  it("does not send to Expo when both notification settings are off", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      settings: { notifyOnAgentFinished: false, notifyOnAgentCommitted: false },
    } as unknown as Awaited<ReturnType<typeof prisma.user.findUnique>>)

    await notifyTurnCompletion({ userId: "user-1", chatId: "chat-1", status: "completed" })

    expect(sendExpoPushToUser).not.toHaveBeenCalled()
  })

  it("still sends web push when the Expo channel fails, and vice versa", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      settings: { notifyOnAgentFinished: true, notifyOnAgentCommitted: true },
    } as unknown as Awaited<ReturnType<typeof prisma.user.findUnique>>)
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})

    vi.mocked(sendExpoPushToUser).mockRejectedValueOnce(new Error("db down"))
    await expect(
      notifyTurnCompletion({ userId: "user-1", chatId: "chat-1", status: "completed" })
    ).resolves.toBeUndefined()
    expect(sendWebPushToUser).toHaveBeenCalledTimes(1)

    vi.mocked(sendWebPushToUser).mockRejectedValueOnce(new Error("db down"))
    await expect(
      notifyTurnCompletion({ userId: "user-1", chatId: "chat-2", status: "completed" })
    ).resolves.toBeUndefined()
    expect(sendExpoPushToUser).toHaveBeenCalledTimes(2)
    consoleError.mockRestore()
  })
})
