import { describe, expect, it } from "vitest"
import { nanoid } from "nanoid"
import { DRAFT_CHAT_ID_PREFIX, isDraftChatId, migrateLocalChatState, removeLocalChatStateFor } from "./chat-state"

describe("isDraftChatId", () => {
  it("recognises an id built with the draft prefix", () => {
    expect(isDraftChatId(`${DRAFT_CHAT_ID_PREFIX}${nanoid()}`)).toBe(true)
  })

  it("rejects a persisted chat id", () => {
    expect(isDraftChatId("cmg1x2y3z0000abcdefghijkl")).toBe(false)
  })

  it("rejects an id that only contains the prefix", () => {
    expect(isDraftChatId("chat-draft-123")).toBe(false)
  })

  it("treats a missing id as not a draft", () => {
    expect(isDraftChatId(null)).toBe(false)
    expect(isDraftChatId(undefined)).toBe(false)
  })
})

describe("attached files", () => {
  const file = new File(["File content"], "notes.txt")
  const files = [{ id: "file-1", file, name: file.name, size: file.size }]
  const state = { previewStates: {}, queuedMessages: {}, drafts: {}, draftFiles: { "draft-1": files, other: [] } }

  it("move with a new chat when it gets its real id, and go away with a deleted chat", () => {
    const migrated = migrateLocalChatState(state, "draft-1", "chat-1")
    expect(migrated.draftFiles).toEqual({ "chat-1": files, other: [] })
    expect(removeLocalChatStateFor(migrated, ["chat-1"]).draftFiles).toEqual({ other: [] })
  })
})
