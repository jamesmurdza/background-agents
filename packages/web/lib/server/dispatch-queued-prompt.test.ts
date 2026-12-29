import { beforeEach, describe, expect, it, vi } from "vitest"
import { SECRETS_UNAVAILABLE_CODE, TURN_SECRETS_UNAVAILABLE_MESSAGE } from "@/lib/secrets-failure"
import { dispatchQueuedPrompt } from "./dispatch-queued-prompt"

const mocks = vi.hoisted(() => ({ claim: vi.fn(), send: vi.fn(), release: vi.fn() }))
vi.mock("@/app/api/chats/[chatId]/messages/_lib/send-turn", () => ({ sendChatTurn: mocks.send }))
vi.mock("@/lib/server/prompt-queue", () => ({ claimNextPrompt: mocks.claim, releaseFailedPrompt: mocks.release }))

beforeEach(() => {
  vi.resetAllMocks()
  mocks.claim.mockResolvedValue({
    id: "queued-1", content: "Run after the current turn", agent: "codex", model: "test-model",
    userMessageId: "user-1", assistantMessageId: "assistant-1",
  })
})

describe("queued prompt startup errors", () => {
  it.each([
    { status: 503, code: SECRETS_UNAVAILABLE_CODE, error: "Upstream details", reason: TURN_SECRETS_UNAVAILABLE_MESSAGE },
    { status: 503, code: undefined, error: "Upstream details", reason: "Couldn't start queued prompt (HTTP 503)" },
    { status: 500, code: "SANDBOX_UNRECOVERABLE", error: "Sandbox is in an unrecoverable error state.", reason: "Sandbox is in an unrecoverable error state." },
    { status: 500, code: "AGENT_ERROR", error: "Internal details", reason: "Couldn't start queued prompt (HTTP 500)" },
    { status: 400, code: undefined, error: "Model unavailable", reason: "Model unavailable" },
    { status: 429, code: undefined, error: "DAILY_LIMIT_EXCEEDED", message: "You're out of credits.", reason: "You're out of credits." },
    { status: 503, code: undefined, error: "SHARED_CREDS_UNAVAILABLE", message: "Shared Claude is temporarily unavailable.", reason: "Shared Claude is temporarily unavailable." },
  ])("pauses the claimed prompt and stores the safe message for HTTP $status ($error)", async ({ status, code, error, message, reason }) => {
    mocks.send.mockResolvedValue(Response.json({ code, error, message }, { status }))

    await expect(dispatchQueuedPrompt("chat-1", "owner-1")).resolves.toBe("paused")
    expect(mocks.release.mock.calls).toEqual([["queued-1", reason]])
  })
})
