/**
 * Unit tests for resolveModelForAgent — the single resolver that decides which
 * model an agent should use, honoring the user's saved default preference only
 * when it's actually applicable.
 *
 * Pure function — no mocks needed. Fixtures use real agents/models so the test
 * stays honest about the credential rules.
 */
import { describe, it, expect } from "vitest"
import {
  resolveModelForAgent,
  resolveAgent,
  resolveAgentAndModel,
  resolveAgentSlug,
  getDefaultAgent,
  type CustomEndpoint,
  getAgentModels,
  resolveChatModel,
  getDefaultModelForAgent,
  hasCredentialsForModel,
  agentUsesSharedPool,
  sharedCodexPoolEligible,
  sharedPoolProviderForModel,
} from "@background-agents/common"

describe("Codex model selection by authentication route", () => {
  it.each([undefined, null, {}, { CODEX_CREDENTIALS: true }, { OPENAI_API_KEY: true }])(
    "uses the current default with flags %j",
    (flags) => expect(getDefaultModelForAgent("codex", flags)).toBe("gpt-6.1-sol")
  )

  it.each([{ CODEX_CREDENTIALS: true }, { CODEX_CREDENTIALS: true, OPENAI_API_KEY: true }])(
    "does not offer an API-only model on the subscription route %j",
    (flags) => {
      const retired = getAgentModels("codex").find(m => m.value === "gpt-5.5")!
      expect(hasCredentialsForModel(retired, flags, "codex")).toBe(false)
      expect(resolveModelForAgent("codex", flags, retired.value)).toBe("gpt-6.1-sol")
      expect(resolveChatModel("codex", retired.value, flags, retired.value)).toBe("gpt-6.1-sol")
    }
  )

  it("preserves API-only saved choices and custom endpoints", () => {
    const flags = { OPENAI_API_KEY: true }
    expect(resolveChatModel("codex", "gpt-5.5", flags)).toBe("gpt-5.5")
    expect(resolveModelForAgent("codex", flags, "gpt-5.5")).toBe("gpt-5.5")
    const endpoint: CustomEndpoint = { id: "codex-qa", name: "Private", type: "codex", baseUrl: "https://example.com", model: "gpt-5.5", headers: "" }
    expect(resolveChatModel("codex", "endpoint:codex-qa", { CODEX_CREDENTIALS: true }, null, [endpoint])).toBe("endpoint:codex-qa")
    expect(resolveChatModel("codex", "gpt-6-astra", { CODEX_CREDENTIALS: true })).toBe("gpt-6-astra")
  })
})

describe("the shared Codex pool", () => {
  it("is eligible only when the pool is available and the user has no own credential", () => {
    expect(sharedCodexPoolEligible({ CODEX_SHARED_POOL_AVAILABLE: true })).toBe(true)
    expect(sharedCodexPoolEligible({})).toBe(false)
    expect(sharedCodexPoolEligible({ CODEX_SHARED_POOL_AVAILABLE: true, CODEX_CREDENTIALS: true })).toBe(false)
    expect(sharedCodexPoolEligible({ CODEX_SHARED_POOL_AVAILABLE: true, OPENAI_API_KEY: true })).toBe(false)
  })

  it("unlocks a real-key model via agentUsesSharedPool / hasCredentialsForModel without any own credential", () => {
    const flags = { CODEX_SHARED_POOL_AVAILABLE: true }
    expect(agentUsesSharedPool("codex", flags)).toBe(true)
    const model = getAgentModels("codex").find((m) => m.value !== "gpt-5.5")!
    expect(hasCredentialsForModel(model, flags, "codex")).toBe(true)
  })

  it("never unlocks the API-only retired model (gpt-5.5), pool or not", () => {
    const flags = { CODEX_SHARED_POOL_AVAILABLE: true }
    const retired = getAgentModels("codex").find((m) => m.value === "gpt-5.5")!
    expect(hasCredentialsForModel(retired, flags, "codex")).toBe(false)
    expect(sharedPoolProviderForModel("codex", "gpt-5.5", flags)).toBeNull()
  })

  it("locks again once the shared balance is exhausted, same as the Claude pool", () => {
    const flags = { CODEX_SHARED_POOL_AVAILABLE: true, SHARED_BALANCE_EXHAUSTED: true }
    const model = getAgentModels("codex").find((m) => m.value !== "gpt-5.5")!
    expect(hasCredentialsForModel(model, flags, "codex")).toBe(false)
    expect(agentUsesSharedPool("codex", flags)).toBe(true)
  })

  it("stops counting as a shared run once the user has their own subscription or API key", () => {
    expect(agentUsesSharedPool("codex", { CODEX_SHARED_POOL_AVAILABLE: true, CODEX_CREDENTIALS: true })).toBe(false)
    expect(agentUsesSharedPool("codex", { CODEX_SHARED_POOL_AVAILABLE: true, OPENAI_API_KEY: true })).toBe(false)
  })

  it("reports the shared provider for the price-discount display", () => {
    const flags = { CODEX_SHARED_POOL_AVAILABLE: true }
    const model = getAgentModels("codex").find((m) => m.value !== "gpt-5.5")!
    expect(sharedPoolProviderForModel("codex", model.value, flags)).toBe("codex")
    expect(sharedPoolProviderForModel("codex", model.value, { CODEX_CREDENTIALS: true })).toBeNull()
  })
})

describe("resolveModelForAgent", () => {
  it("offers supported free models and resolves a retired saved selection", () => {
    const models = getAgentModels("opencode")
    expect(models.find(m => m.value === "opencode/mimo-v2.6-flash-free")?.requiresKey).toBe("none")
    expect(models.some(m => m.value === "opencode/mimo-v2.5-free")).toBe(false)
    expect(resolveChatModel("opencode", "opencode/mimo-v2.5-free", {})).not.toBe("opencode/mimo-v2.5-free")
  })
  it("honors a saved preference that belongs to the agent and is usable", () => {
    const model = resolveModelForAgent("gemini", { GEMINI_API_KEY: true }, "gemini-3.1-pro-preview")
    expect(model).toBe("gemini-3.1-pro-preview")
  })

  it("ignores a saved preference the user can't use (locked), falling back to the agent default", () => {
    // No Gemini credentials → the preferred (locked) model is dropped in favor
    // of the standard default rather than landing the user on a dead end.
    const model = resolveModelForAgent("gemini", {}, "gemini-3.1-pro-preview")
    expect(model).not.toBe("gemini-3.1-pro-preview")
    expect(model).toBe("gemini-3.5-flash-lite") // hardcoded default for the agent
  })

  it("ignores a saved preference that belongs to a different agent", () => {
    // "opus" is a claude-code model; it must not leak into the gemini agent.
    const model = resolveModelForAgent("gemini", { GEMINI_API_KEY: true }, "opus")
    expect(model).toBe("gemini-3.5-flash-lite")
  })

  it("falls back to the agent default when no preference is set", () => {
    expect(resolveModelForAgent("gemini", { GEMINI_API_KEY: true }, null)).toBe("gemini-3.5-flash-lite")
    expect(resolveModelForAgent("gemini", { GEMINI_API_KEY: true }, undefined)).toBe("gemini-3.5-flash-lite")
  })

  it("honors a saved preference pointing at a custom endpoint when endpoints are supplied", () => {
    const endpoint: CustomEndpoint = {
      id: "e1",
      name: "My Endpoint",
      type: "opencode",
      baseUrl: "https://example.com",
      model: "some-model",
      headers: "",
    }
    const model = resolveModelForAgent("opencode", {}, "endpoint:e1", [endpoint])
    expect(model).toBe("endpoint:e1")
  })
})

describe("resolveAgent", () => {
  it("prefers the caller-preferred agent over everything", () => {
    expect(resolveAgent("gemini", "claude-code")).toBe("gemini")
  })

  it("falls back to the settings default when no preferred agent", () => {
    expect(resolveAgent(null, "claude-code")).toBe("claude-code")
    expect(resolveAgent(undefined, "gemini")).toBe("gemini")
  })

  it("falls back to the hardcoded default agent when nothing is set", () => {
    expect(resolveAgent(null, null)).toBe(getDefaultAgent())
  })
})

describe("resolveAgentAndModel", () => {
  it("resolves both, honoring preferred values first", () => {
    const result = resolveAgentAndModel(
      "gemini",
      "gemini-3.1-pro-preview",
      { defaultAgent: "claude-code", defaultModel: "opus" },
      { GEMINI_API_KEY: true }
    )
    expect(result).toEqual({ agent: "gemini", model: "gemini-3.1-pro-preview" })
  })

  it("falls back through settings to defaults when no preferred values", () => {
    const result = resolveAgentAndModel(
      null,
      null,
      { defaultAgent: "gemini", defaultModel: "gemini-3.1-pro-preview" },
      { GEMINI_API_KEY: true }
    )
    expect(result).toEqual({ agent: "gemini", model: "gemini-3.1-pro-preview" })
  })

  it("does not let a settings model from another agent leak in", () => {
    // defaultModel "opus" belongs to claude-code, but the resolved agent is
    // gemini → the mismatched model is dropped for gemini's default.
    const result = resolveAgentAndModel(
      "gemini",
      null,
      { defaultAgent: "claude-code", defaultModel: "opus" },
      { GEMINI_API_KEY: true }
    )
    expect(result).toEqual({ agent: "gemini", model: "gemini-3.5-flash-lite" })
  })
})

describe("resolveAgentSlug", () => {
  it("maps friendly aliases to their agent ids", () => {
    expect(resolveAgentSlug("factory")).toBe("droid")
    expect(resolveAgentSlug("claude")).toBe("claude-code")
  })

  it("maps canonical ids to themselves", () => {
    expect(resolveAgentSlug("kimi")).toBe("kimi")
    expect(resolveAgentSlug("opencode")).toBe("opencode")
    expect(resolveAgentSlug("claude-code")).toBe("claude-code")
  })

  it("is case-insensitive", () => {
    expect(resolveAgentSlug("Factory")).toBe("droid")
    expect(resolveAgentSlug("KIMI")).toBe("kimi")
  })

  it("returns null for unknown or empty slugs", () => {
    expect(resolveAgentSlug("bogus")).toBeNull()
    expect(resolveAgentSlug("")).toBeNull()
    expect(resolveAgentSlug(null)).toBeNull()
    expect(resolveAgentSlug(undefined)).toBeNull()
  })
})
