/**
 * Agent model catalog
 *
 * The model lists below churn independently of the resolution/credential
 * logic in agents.ts — they get updated whenever a vendor ships a new model
 * or retires an old one (see e.g. the "sync agent model catalogs with vendor
 * docs" commits), without touching how a model gets picked or gated. Keeping
 * that data in its own module keeps those diffs from mixing with logic
 * changes in agents.ts.
 */

import type { Agent, ProviderId } from "./agents"

export interface ModelOption {
  value: string
  label: string
  /**
   * Which provider's API key is required for this model. "none" means no key
   * needed — which also covers custom-endpoint options (value `endpoint:<id>`),
   * whose connection config travels with the endpoint itself.
   */
  requiresKey?: ProviderId | "none"
  /**
   * Published input rate in USD per million tokens; 0 means free. A *list* rate —
   * the picker divides it by the shared pool's discount before showing it.
   * Omitted for custom endpoints and auto routers, whose cost isn't known ahead
   * of time.
   */
  priceUsdPerM?: number
}

/**
 * Models allowed to run on the server-shared OpenCode API key.
 *
 * The shared key is an OpenCode **Go** subscription key, so these must use the
 * `opencode-go/` prefix to route through Go (the $10/mo pool the key pays for).
 * The `opencode/` prefix would route through OpenCode **Zen** (pay-as-you-go),
 * where the Go key has no balance — that yields an "insufficient balance" error.
 */
export const SHARED_OPENCODE_ALLOWED = new Set<string>([
  // GLM-5.2 deprecated upstream (Nov 19, 2026) and dropped from Go's catalog —
  // GLM-5.3 below is the live successor (removed below too).
  "opencode-go/glm-5.3",
  "opencode-go/kimi-k3.1-pro",
  // Kimi K2.7 Code retired from Go's catalog (Dec 1, 2026), so it's no longer
  // allowed here or listed below.
  "opencode-go/mimo-v2.6-flash",
  "opencode-go/minimax-m3",
  // Renamed upstream from Qwen3.6 Plus to Qwen3.7 Plus in Go's catalog.
  "opencode-go/qwen3.7-plus",
  "opencode-go/deepseek-v4-pro",
  "opencode-go/deepseek-v4.1-flash",
])

/**
 * Pro-tier Gemini models (requiresKey "gemini") that the server-shared Gemini
 * pool must NOT unlock, across every agent that exposes them (Gemini, Pi,
 * Droid). The shared key backs only the cheaper Flash tier for free usage;
 * running Pro requires the user's own stored GEMINI_API_KEY. New Flash models
 * stay available by default — only the ids listed here are gated.
 */
export const SHARED_GEMINI_POOL_PRO_MODELS = new Set<string>([
  "gemini-2.5-pro",
  "gemini-3-pro-preview",
  "gemini-3.1-pro-preview",
  "gemini-4-carbon",
  "gemini-4-neon",
  "google/gemini-3.1-pro-preview",
  "google/gemini-4-argon",
  "google/gemini-4-carbon",
  "google/gemini-4-neon",
])

/**
 * Claude Code models the server-shared Claude pool must NOT unlock. Unlike every
 * other anthropic model on claude-code, these run only on the user's OWN key or
 * subscription token — never the free shared pool. Fable ($10/M) is too costly to
 * serve for free, so it's BYOK-only. This also retroactively gates existing chats
 * still pointed at such a model: with no personal Anthropic credential the picker
 * shows a lock and the send path (hasRequiredCredentials) blocks the turn.
 */
export const SHARED_CLAUDE_POOL_EXCLUDED_MODELS = new Set<string>(["fable"])

export const agentModels: Record<Agent, ModelOption[]> = {
  "claude-code": [
    { value: "sonnet", label: "Sonnet", requiresKey: "anthropic", priceUsdPerM: 2 },
    { value: "opus", label: "Opus", requiresKey: "anthropic", priceUsdPerM: 5 },
    { value: "haiku", label: "Haiku", requiresKey: "anthropic", priceUsdPerM: 1 },
    // BYOK-only: excluded from the shared Claude pool (see
    // SHARED_CLAUDE_POOL_EXCLUDED_MODELS). priceUsdPerM is shown as an indicative
    // list rate even though the user runs it on their own key.
    { value: "fable", label: "Fable", requiresKey: "anthropic", priceUsdPerM: 10 },
    { value: "default", label: "Auto", requiresKey: "anthropic" },
    { value: "best", label: "Best", requiresKey: "anthropic" },
  ],
  "eliza": [
    { value: "eliza-classic-1.0", label: "Eliza Classic", requiresKey: "none", priceUsdPerM: 0 },
  ],
  "opencode": [
    // Free models (opencode/) - no API key needed
    { value: "opencode/big-pickle", label: "Big Pickle", requiresKey: "none", priceUsdPerM: 0 },
    // nemotron-3-ultra-free was retired upstream; nemotron-3.5-super-vl-free
    // (the larger 120B-class tier, vs. the smaller -lightning- tier) is the
    // closest live successor.
    { value: "opencode/nemotron-3.5-super-vl-free", label: "Nemotron 3.5 Super VL", requiresKey: "none", priceUsdPerM: 0 },
    { value: "opencode/mimo-v2.6-flash-free", label: "MiMo v2.6 Flash", requiresKey: "none", priceUsdPerM: 0 },
    { value: "opencode/deepseek-v4.1-flash-free", label: "DeepSeek V4.1 Flash", requiresKey: "none", priceUsdPerM: 0 },
    { value: "opencode/nemotron-3.5-lightning-free", label: "Nemotron 3.5 Lightning", requiresKey: "none", priceUsdPerM: 0 },
    { value: "opencode/hy4-flash-free", label: "Hy4 Flash", requiresKey: "none", priceUsdPerM: 0 },
    // Was "flint-40b-free" — wrong id; OpenCode's free-tier catalog lists it
    // as flint-v1.1-free.
    { value: "opencode/flint-v1.1-free", label: "Flint v1.1", requiresKey: "none", priceUsdPerM: 0 },
    // Curated OpenCode Go models (opencode-go/ prefix), runnable on the
    // server-shared Go subscription key. Shown first when OPENCODE_API_KEY is
    // available. These route through Go, not Zen — see SHARED_OPENCODE_ALLOWED.
    // priceUsdPerM is the input $/M-token rate from OpenCode's published Go rate card.
    // GLM-5.2 deprecated upstream (Nov 19, 2026) and dropped from Go's catalog.
    // GLM-5.4 (Dec 3, 2026) is the newest tier; GLM-5.3 is still offered.
    { value: "opencode-go/glm-5.4", label: "GLM-5.4", requiresKey: "opencode", priceUsdPerM: 1.4 },
    { value: "opencode-go/glm-5.3", label: "GLM-5.3", requiresKey: "opencode", priceUsdPerM: 1.4 },
    // Kimi K3.2 Flash — also now on Moonshot's own API platform, see the
    // "kimi" agent's own catalog below.
    { value: "opencode-go/kimi-k3.2-flash", label: "Kimi K3.2 Flash", requiresKey: "opencode" },
    { value: "opencode-go/kimi-k3.1-pro", label: "Kimi K3.1 Pro", requiresKey: "opencode", priceUsdPerM: 2 },
    { value: "opencode-go/kimi-k3", label: "Kimi K3", requiresKey: "opencode", priceUsdPerM: 3 },
    // Kimi K2.7 Code retired from Go's catalog Dec 1, 2026.
    { value: "opencode-go/mimo-v2.6-pro", label: "MiMo v2.6 Pro", requiresKey: "opencode", priceUsdPerM: 0.435 },
    { value: "opencode-go/mimo-v2.6-flash", label: "MiMo v2.6 Flash", requiresKey: "opencode", priceUsdPerM: 0.14 },
    { value: "opencode-go/minimax-m4", label: "MiniMax M4", requiresKey: "opencode", priceUsdPerM: 0.8 },
    // MiniMax M3.1 Flash sits between M3 and M4 in Go's own catalog — was missing here.
    { value: "opencode-go/minimax-m3.1-flash", label: "MiniMax M3.1 Flash", requiresKey: "opencode" },
    { value: "opencode-go/minimax-m3", label: "MiniMax M3", requiresKey: "opencode", priceUsdPerM: 0.3 },
    { value: "opencode-go/qwen4-max", label: "Qwen4 Max", requiresKey: "opencode", priceUsdPerM: 1.5 },
    { value: "opencode-go/qwen3.8-max", label: "Qwen3.8 Max", requiresKey: "opencode", priceUsdPerM: 2 },
    { value: "opencode-go/step-5", label: "Step 5", requiresKey: "opencode", priceUsdPerM: 1 },
    // Renamed upstream from Qwen3.6 Plus to Qwen3.7 Plus in Go's catalog.
    { value: "opencode-go/qwen3.7-plus", label: "Qwen3.7 Plus", requiresKey: "opencode", priceUsdPerM: 0.4 },
    { value: "opencode-go/deepseek-v4-pro", label: "DeepSeek V4 Pro", requiresKey: "opencode", priceUsdPerM: 0.66 },
    { value: "opencode-go/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", requiresKey: "opencode", priceUsdPerM: 0.15 },
    // Gemini 4 Argon is the only Gemini tier in Go's live catalog — was missing here.
    { value: "opencode-go/gemini-4-argon", label: "Gemini 4 Argon", requiresKey: "opencode" },

    // Remaining paid models — route through OpenCode Zen (pay-as-you-go credits).
    // Preserve original order, excluding duplicates.
    // Claude Sonnet 4.5 retired from Zen (Dec 7, 2026); Opus 4.5 is deprecated
    // upstream (retiring Jan 22, 2027) — both removed here and below.
    { value: "opencode/claude-sonnet-4-6", label: "Claude Sonnet 4.6", requiresKey: "opencode" },
    { value: "opencode/claude-sonnet-5", label: "Claude Sonnet 5", requiresKey: "opencode" },
    { value: "opencode/claude-sonnet-5-5", label: "Claude Sonnet 5.5", requiresKey: "opencode" },
    // Current Anthropic flagship (Opus/Sonnet 5.6) — was missing here.
    { value: "opencode/claude-sonnet-5-6", label: "Claude Sonnet 5.6", requiresKey: "opencode" },
    { value: "opencode/claude-haiku-4-5", label: "Claude Haiku 4.5", requiresKey: "opencode" },
    { value: "opencode/claude-haiku-5-5", label: "Claude Haiku 5.5", requiresKey: "opencode" },
    { value: "opencode/claude-opus-4-6", label: "Claude Opus 4.6", requiresKey: "opencode" },
    { value: "opencode/claude-opus-4-7", label: "Claude Opus 4.7", requiresKey: "opencode" },
    { value: "opencode/claude-opus-4-8", label: "Claude Opus 4.8", requiresKey: "opencode" },
    { value: "opencode/claude-opus-5", label: "Claude Opus 5", requiresKey: "opencode" },
    { value: "opencode/claude-opus-5-5", label: "Claude Opus 5.5", requiresKey: "opencode" },
    { value: "opencode/claude-opus-5-6", label: "Claude Opus 5.6", requiresKey: "opencode" },
    { value: "opencode/claude-fable-5", label: "Claude Fable 5", requiresKey: "opencode" },
    { value: "opencode/claude-fable-5-1", label: "Claude Fable 5.1", requiresKey: "opencode" },
    { value: "opencode/claude-fable-5-2", label: "Claude Fable 5.2", requiresKey: "opencode" },
    // gpt-5 and gpt-5-nano are deprecated by OpenAI (shutdown Dec 11, 2026).
    { value: "opencode/gpt-5.5", label: "GPT-5.5", requiresKey: "opencode" },
    { value: "opencode/gpt-5.6-sol", label: "GPT-5.6 Sol", requiresKey: "opencode" },
    { value: "opencode/gpt-5.6-terra", label: "GPT-5.6 Terra", requiresKey: "opencode" },
    { value: "opencode/gpt-5.6-luna", label: "GPT-5.6 Luna", requiresKey: "opencode" },
    { value: "opencode/gpt-6-astra", label: "GPT-6 Astra", requiresKey: "opencode" },
    { value: "opencode/gpt-6-sol", label: "GPT-6 Sol", requiresKey: "opencode" },
    { value: "opencode/gpt-6-luna", label: "GPT-6 Luna", requiresKey: "opencode" },
    { value: "opencode/gpt-6.1-sol", label: "GPT-6.1 Sol", requiresKey: "opencode" },
    { value: "opencode/gpt-6.3-astra", label: "GPT-6.3 Astra", requiresKey: "opencode" },
    { value: "opencode/gpt-6.2-astra", label: "GPT-6.2 Astra", requiresKey: "opencode" },
    { value: "opencode/gpt-6.2-sol", label: "GPT-6.2 Sol", requiresKey: "opencode" },
    // Zen has no Gemini "pro" tier. gemini-3.5-flash is superseded by the 3.6/3.8
    // Flash tiers below. Gemini 4 Argon is deprecated upstream at Google but
    // Zen's own live catalog still serves it as a distinct id alongside Carbon
    // — matches the kilo/pi catalogs below, which keep it for the same reason.
    { value: "opencode/gemini-3.6-flash", label: "Gemini 3.6 Flash", requiresKey: "opencode" },
    { value: "opencode/gemini-3.8-flash", label: "Gemini 3.8 Flash", requiresKey: "opencode" },
    { value: "opencode/gemini-4-argon", label: "Gemini 4 Argon", requiresKey: "opencode" },
    { value: "opencode/gemini-4-neon", label: "Gemini 4 Neon", requiresKey: "opencode" },
    { value: "opencode/gemini-4-carbon", label: "Gemini 4 Carbon", requiresKey: "opencode" },
    { value: "opencode/gemini-4-hydrogen", label: "Gemini 4 Hydrogen", requiresKey: "opencode" },
    { value: "opencode/gemini-helium", label: "Gemini Helium", requiresKey: "opencode" },
    // Other Zen models
    { value: "opencode/kimi-k3.1-pro", label: "Kimi K3.1 Pro", requiresKey: "opencode" },
    { value: "opencode/kimi-k3", label: "Kimi K3", requiresKey: "opencode" },
    { value: "opencode/qwen3.8-max", label: "Qwen3.8 Max", requiresKey: "opencode" },
    { value: "opencode/grok-4.7", label: "Grok 4.7", requiresKey: "opencode" },
    // Anthropic direct models — route to Anthropic on the user's own Anthropic key
    { value: "anthropic/claude-sonnet-4-6", label: "Claude Sonnet 4.6", requiresKey: "anthropic" },
    { value: "anthropic/claude-sonnet-5", label: "Claude Sonnet 5", requiresKey: "anthropic" },
    { value: "anthropic/claude-sonnet-5-5", label: "Claude Sonnet 5.5", requiresKey: "anthropic" },
    // Current Anthropic flagship (Opus/Sonnet 5.6) — was missing here.
    { value: "anthropic/claude-sonnet-5-6", label: "Claude Sonnet 5.6", requiresKey: "anthropic" },
    { value: "anthropic/claude-haiku-4-5", label: "Claude Haiku 4.5", requiresKey: "anthropic" },
    { value: "anthropic/claude-haiku-5-5", label: "Claude Haiku 5.5", requiresKey: "anthropic" },
    { value: "anthropic/claude-opus-4-6", label: "Claude Opus 4.6", requiresKey: "anthropic" },
    { value: "anthropic/claude-opus-4-7", label: "Claude Opus 4.7", requiresKey: "anthropic" },
    { value: "anthropic/claude-opus-4-8", label: "Claude Opus 4.8", requiresKey: "anthropic" },
    { value: "anthropic/claude-opus-5", label: "Claude Opus 5", requiresKey: "anthropic" },
    { value: "anthropic/claude-opus-5-5", label: "Claude Opus 5.5", requiresKey: "anthropic" },
    { value: "anthropic/claude-opus-5-6", label: "Claude Opus 5.6", requiresKey: "anthropic" },
    { value: "anthropic/claude-fable-5", label: "Claude Fable 5", requiresKey: "anthropic" },
    { value: "anthropic/claude-fable-5-1", label: "Claude Fable 5.1", requiresKey: "anthropic" },
    { value: "anthropic/claude-fable-5-2", label: "Claude Fable 5.2", requiresKey: "anthropic" },
    // OpenAI direct models — route to OpenAI on the user's own OpenAI key.
    // The GPT-3.5/4/4o/4.1, GPT-5/5.1/5.2 and o-series ids are shut down or
    // deprecated (see developers.openai.com/api/docs/deprecations and
    // learn.chatgpt.com/docs/models, which lists GPT-5.2 as no longer
    // available alongside GPT-5.3-codex and GPT-5.4/5.4-mini).
    // Current OpenAI flagship — was missing here (present in the opencode/
    // Zen-routed block above).
    { value: "openai/gpt-6.3-astra", label: "GPT-6.3 Astra", requiresKey: "openai" },
    { value: "openai/gpt-6.2-astra", label: "GPT-6.2 Astra", requiresKey: "openai" },
    { value: "openai/gpt-6.2-sol", label: "GPT-6.2 Sol", requiresKey: "openai" },
    { value: "openai/gpt-6.1-sol", label: "GPT-6.1 Sol", requiresKey: "openai" },
    { value: "openai/gpt-6.1-terra", label: "GPT-6.1 Terra", requiresKey: "openai" },
    { value: "openai/gpt-6-astra", label: "GPT-6 Astra", requiresKey: "openai" },
    { value: "openai/gpt-6-sol", label: "GPT-6 Sol", requiresKey: "openai" },
    { value: "openai/gpt-6-luna", label: "GPT-6 Luna", requiresKey: "openai" },
    { value: "openai/gpt-5.5", label: "GPT-5.5", requiresKey: "openai" },
  ],
  "command-code": [
    // Command Code's own catalog, routed through the user's Command Code plan
    // on COMMAND_CODE_API_KEY. Ids are the catalog's EXACT ids (the CLI rejects
    // anything else). No priceUsdPerM: usage bills against the user's own
    // Command Code plan, not ours, so the picker shows no price.
    //
    // Every model needs the one key: print mode refuses to start without a
    // Command Code credential, even for BYOK providers, so there is no
    // requiresKey: "none" tier here. The `Min plan` column of the catalog also
    // gates these — the open models below are the widest-available tier, which
    // is why they lead and why the default model is one of them.
    //
    // ── Open models ──
    { value: "xiaomi/mimo-v2.6-pro", label: "MiMo v2.6 Pro", requiresKey: "commandcode" },
    { value: "xiaomi/mimo-v2.6-flash", label: "MiMo v2.6 Flash", requiresKey: "commandcode" },
    { value: "zai-org/GLM-5.4", label: "GLM-5.4", requiresKey: "commandcode" },
    { value: "zai-org/GLM-5.3", label: "GLM-5.3", requiresKey: "commandcode" },
    { value: "z-ai/glm-5.3-flash", label: "GLM-5.3 Flash", requiresKey: "commandcode" },
    { value: "deepseek/deepseek-v4-pro", label: "DeepSeek V4 Pro", requiresKey: "commandcode" },
    { value: "deepseek/deepseek-v4-flash", label: "DeepSeek V4 Flash", requiresKey: "commandcode" },
    // Catalog's current default model (per Command Code's own CLI docs).
    { value: "deepseek/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", requiresKey: "commandcode" },
    // Kimi K3.2 Flash is Moonshot's newest release in Command Code's own catalog
    // (after K3.1 Pro) — was missing here.
    { value: "moonshotai/Kimi-K3.2-Flash", label: "Kimi K3.2 Flash", requiresKey: "commandcode" },
    { value: "moonshotai/Kimi-K3.1-Pro", label: "Kimi K3.1 Pro", requiresKey: "commandcode" },
    { value: "moonshotai/Kimi-K3", label: "Kimi K3", requiresKey: "commandcode" },
    { value: "minimax/minimax-m4", label: "MiniMax M4", requiresKey: "commandcode" },
    { value: "MiniMaxAI/MiniMax-M3", label: "MiniMax M3", requiresKey: "commandcode" },
    { value: "stepfun/Step-5", label: "Step 5", requiresKey: "commandcode" },
    // Current Qwen flagship (per Command Code's own model catalog).
    { value: "Qwen/Qwen4-Max", label: "Qwen 4 Max", requiresKey: "commandcode" },
    { value: "Qwen/Qwen3.8-Max", label: "Qwen 3.8 Max", requiresKey: "commandcode" },
    { value: "Qwen/Qwen3.8-Flash", label: "Qwen 3.8 Flash", requiresKey: "commandcode" },
    { value: "nvidia/nemotron-3-ultra-550b-a55b", label: "Nemotron 3 Ultra", requiresKey: "commandcode" },
    // ── Anthropic (Pro plan and above) ──
    // Current Anthropic flagship per Command Code's own model catalog — was missing here.
    { value: "claude-sonnet-5-6", label: "Claude Sonnet 5.6", requiresKey: "commandcode" },
    { value: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", requiresKey: "commandcode" },
    { value: "claude-sonnet-5", label: "Claude Sonnet 5", requiresKey: "commandcode" },
    { value: "claude-opus-5-6", label: "Claude Opus 5.6", requiresKey: "commandcode" },
    { value: "claude-opus-5-5", label: "Claude Opus 5.5", requiresKey: "commandcode" },
    { value: "claude-opus-5", label: "Claude Opus 5", requiresKey: "commandcode" },
    { value: "claude-opus-4-8", label: "Claude Opus 4.8", requiresKey: "commandcode" },
    { value: "claude-fable-5-1", label: "Claude Fable 5.1", requiresKey: "commandcode" },
    { value: "claude-fable-5-2", label: "Claude Fable 5.2", requiresKey: "commandcode" },
    { value: "claude-haiku-5-5", label: "Claude Haiku 5.5", requiresKey: "commandcode" },
    { value: "claude-haiku-4-5", label: "Claude Haiku 4.5", requiresKey: "commandcode" },
    { value: "gpt-6.3-astra", label: "GPT-6.3 Astra", requiresKey: "commandcode" },
    // ── OpenAI (Pro plan and above) ──
    // Current OpenAI flagships per the catalog (Astra marked flagship).
    { value: "gpt-6.2-astra", label: "GPT-6.2 Astra", requiresKey: "commandcode" },
    { value: "gpt-6.2-sol", label: "GPT-6.2 Sol", requiresKey: "commandcode" },
    { value: "gpt-6.1-sol", label: "GPT-6.1 Sol", requiresKey: "commandcode" },
    { value: "gpt-6.1-terra", label: "GPT-6.1 Terra", requiresKey: "commandcode" },
    { value: "gpt-6-astra", label: "GPT-6 Astra", requiresKey: "commandcode" },
    { value: "gpt-6-sol", label: "GPT-6 Sol", requiresKey: "commandcode" },
    { value: "gpt-6-luna", label: "GPT-6 Luna", requiresKey: "commandcode" },
    // gpt-5.3-codex is deprecated by OpenAI (shutdown Apr 1, 2027).
    // ── xAI ──
    { value: "xai/grok-4.7", label: "Grok 4.7", requiresKey: "commandcode" },
    // ── Google (Pro plan and above) ──
    // Current Google flagship per Command Code's own model catalog, alongside
    // Carbon/Argon — was missing here.
    { value: "google/gemini-4-neon", label: "Gemini 4 Neon", requiresKey: "commandcode" },
    { value: "google/gemini-helium", label: "Gemini Helium", requiresKey: "commandcode" },
    // gemini-4-argon is deprecated upstream (routed to Carbon from Dec 15, 2026).
    { value: "google/gemini-4-carbon", label: "Gemini 4 Carbon", requiresKey: "commandcode" },
    { value: "google/gemini-3.8-flash", label: "Gemini 3.8 Flash", requiresKey: "commandcode" },
    { value: "google/gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite", requiresKey: "commandcode" },
    // ── Meta (Pro plan and above) ──
    // Meta's catalog entry (Muse family) was entirely missing here — Muse
    // Wonder is Meta's flagship per Command Code's own model catalog.
    { value: "meta/muse-wonder-1.0", label: "Muse Wonder 1.0", requiresKey: "commandcode" },
  ],
  "codex": [
    // GPT-5.5 retired from Codex/ChatGPT sign-in (Oct 14, 2026) — see
    // https://learn.chatgpt.com/docs/models. GPT-6.2 Astra/Sol are the
    // current generation (Astra for demanding projects, Sol for everyday
    // tasks); GPT-6.1 Sol/Terra and GPT-6 Astra/Luna are still offered.
    // GPT-6 Sol exists upstream but has no Codex model card, so it's not listed.
    // priceUsdPerM is the input $/M-token rate from OpenAI's published API
    // pricing (developers.openai.com/api/docs/pricing) — codex is a
    // SHARED_POOL_AGENTS entry (see shared-pool.ts), so these models need a
    // price the same way the Claude shared pool does.
    { value: "gpt-6.3-astra", label: "GPT-6.3 Astra", requiresKey: "openai" },
    { value: "gpt-6.2-astra", label: "GPT-6.2 Astra", requiresKey: "openai", priceUsdPerM: 8 },
    { value: "gpt-6.2-sol", label: "GPT-6.2 Sol", requiresKey: "openai", priceUsdPerM: 2 },
    { value: "gpt-6.1-sol", label: "GPT-6.1 Sol", requiresKey: "openai", priceUsdPerM: 2 },
    { value: "gpt-6.1-terra", label: "GPT-6.1 Terra", requiresKey: "openai", priceUsdPerM: 1 },
    { value: "gpt-6-astra", label: "GPT-6 Astra", requiresKey: "openai", priceUsdPerM: 10 },
    { value: "gpt-6-luna", label: "GPT-6 Luna", requiresKey: "openai", priceUsdPerM: 0.1 },
    { value: "gpt-5.5", label: "GPT-5.5 (API key only)", requiresKey: "openai", priceUsdPerM: 5 },
  ],
  "copilot": [
    { value: "auto", label: "Auto", requiresKey: "github" },
    { value: "claude-fable-5.2", label: "Claude Fable 5.2", requiresKey: "github" },
    { value: "claude-fable-5.1", label: "Claude Fable 5.1", requiresKey: "github" },
    // Current Anthropic flagship per GitHub's own supported-models docs — was missing here.
    { value: "claude-sonnet-5.6", label: "Claude Sonnet 5.6", requiresKey: "github" },
    { value: "claude-sonnet-5.5", label: "Claude Sonnet 5.5", requiresKey: "github" },
    { value: "claude-sonnet-5", label: "Claude Sonnet 5", requiresKey: "github" },
    { value: "claude-sonnet-4.6", label: "Claude Sonnet 4.6", requiresKey: "github" },
    { value: "claude-opus-5.6", label: "Claude Opus 5.6", requiresKey: "github" },
    { value: "claude-opus-5.5", label: "Claude Opus 5.5", requiresKey: "github" },
    // Claude Opus 5 (bare) retired from Copilot 2026-11-16 with no annual-plan
    // exception (unlike Opus 4.8 below) — see "Model retirement history" on
    // GitHub's supported-models docs. Don't re-add without that table listing it.
    { value: "claude-opus-4.8", label: "Claude Opus 4.8", requiresKey: "github" },
    { value: "claude-haiku-5.5", label: "Claude Haiku 5.5", requiresKey: "github" },
    { value: "claude-haiku-4.5", label: "Claude Haiku 4.5", requiresKey: "github" },
    { value: "gpt-6.3-astra", label: "GPT-6.3 Astra", requiresKey: "github" },
    // Current OpenAI flagships per GitHub's own supported-models docs.
    { value: "gpt-6.2-astra", label: "GPT-6.2 Astra", requiresKey: "github" },
    { value: "gpt-6.2-sol", label: "GPT-6.2 Sol", requiresKey: "github" },
    { value: "gpt-6.1-sol", label: "GPT-6.1 Sol", requiresKey: "github" },
    { value: "gpt-6.1-terra", label: "GPT-6.1 Terra", requiresKey: "github" },
    { value: "gpt-6-astra", label: "GPT-6 Astra", requiresKey: "github" },
    { value: "gpt-6-sol", label: "GPT-6 Sol", requiresKey: "github" },
    { value: "gpt-6-luna", label: "GPT-6 Luna", requiresKey: "github" },
    { value: "gpt-5.6-sol", label: "GPT-5.6 Sol", requiresKey: "github" },
    // GPT-5.6 Terra retired from Copilot 2026-11-16 (no annual-plan exception,
    // unlike Sonnet 4.6/Opus 4.8) — no longer in the supported-models GA table.
    { value: "gpt-5.6-luna", label: "GPT-5.6 Luna", requiresKey: "github" },
    // gpt-5.3-codex (deprecated by OpenAI, shutdown Apr 1, 2027) and
    // gemini-4-argon (deprecated by Google, routed to Carbon from Dec 15, 2026)
    // are left out even though GitHub still lists them.
    // Current-gen Google flagships per GitHub's own supported-models docs,
    // alongside Carbon below — were missing here.
    { value: "gemini-4-neon", label: "Gemini 4 Neon", requiresKey: "github" },
    { value: "gemini-helium", label: "Gemini Helium", requiresKey: "github" },
    { value: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", requiresKey: "github" },
    { value: "gemini-4-carbon", label: "Gemini 4 Carbon", requiresKey: "github" },
    // MAI Code 2 / MAI Code 2 Flash are GA in GitHub's own supported-models
    // docs, superseding the 1.1 generation above — were missing here.
    { value: "mai-code-2", label: "MAI Code 2", requiresKey: "github" },
    { value: "mai-code-2-flash", label: "MAI Code 2 Flash", requiresKey: "github" },
    { value: "kimi-k3.1-pro", label: "Kimi K3.1 Pro", requiresKey: "github" },
    { value: "grok-4.7", label: "Grok 4.7", requiresKey: "github" },
    { value: "grok-4.5", label: "Grok 4.5", requiresKey: "github" },
  ],
  "gemini": [
    // Models with a built-in config in the Gemini CLI (see
    // geminicli.com/docs/reference/configuration). Default first, then Flash
    // tier, then Pro. gemini-2.5-flash/2.5-pro (deprecated, now rerouted to
    // Flash models) and gemini-3-pro-preview (shut down Mar 9, 2026) are gone.
    // Flash-tier priceUsdPerM is the input $/M rate — these run on the shared
    // Gemini pool (see SHARED_GEMINI_POOL_PRO_MODELS). Pro is BYOK-only, so it
    // gets no label — its cost isn't drawn from our shared key.
    { value: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite", requiresKey: "gemini", priceUsdPerM: 0.3 },
    { value: "gemini-3-flash-preview", label: "Gemini 3 Flash", requiresKey: "gemini", priceUsdPerM: 0.5 },
    { value: "gemini-3.8-flash", label: "Gemini 3.8 Flash", requiresKey: "gemini", priceUsdPerM: 0.75 },
    // Current-gen Flash-adjacent models — run on the shared pool like the Flash
    // models above. Every other agent exposing Gemini (opencode, droid, pi,
    // copilot, command-code, kilo) already lists these; were missing here.
    { value: "gemini-3.6-flash", label: "Gemini 3.6 Flash", requiresKey: "gemini", priceUsdPerM: 0.75 },
    { value: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", requiresKey: "gemini", priceUsdPerM: 1.5 },
    { value: "gemini-helium", label: "Gemini Helium", requiresKey: "gemini", priceUsdPerM: 1.5 },
    { value: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro", requiresKey: "gemini" },
    // Current Pro-tier flagships. SHARED_GEMINI_POOL_PRO_MODELS above already
    // gates bare "gemini-4-carbon" / "gemini-4-neon" as exposed by this agent,
    // but they were never actually added to the catalog itself.
    { value: "gemini-4-carbon", label: "Gemini 4 Carbon", requiresKey: "gemini" },
    { value: "gemini-4-neon", label: "Gemini 4 Neon", requiresKey: "gemini" },
  ],
  "goose": [
    // gpt-4o/gpt-4-turbo and claude-sonnet-4-5/claude-opus-4-5 are shut down or
    // deprecated upstream.
    { value: "gpt-6.2-sol", label: "GPT-6.2 Sol", requiresKey: "openai" },
    { value: "gpt-6.2-astra", label: "GPT-6.2 Astra", requiresKey: "openai" },
    { value: "gpt-6.1-sol", label: "GPT-6.1 Sol", requiresKey: "openai" },
    { value: "gpt-6.3-astra", label: "GPT-6.3 Astra", requiresKey: "openai" },
    // Current Anthropic flagship (Opus/Sonnet 5.6) — was missing here.
    { value: "claude-sonnet-5-6", label: "Claude Sonnet 5.6", requiresKey: "anthropic" },
    { value: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", requiresKey: "anthropic" },
    { value: "claude-opus-5-6", label: "Claude Opus 5.6", requiresKey: "anthropic" },
    { value: "claude-opus-5-5", label: "Claude Opus 5.5", requiresKey: "anthropic" },
    { value: "claude-opus-4-7", label: "Claude Opus 4.7", requiresKey: "anthropic" },
    { value: "claude-fable-5-2", label: "Claude Fable 5.2", requiresKey: "anthropic" },
    // Goose's own providers docs list a Google/Gemini section (gemini-3.1-pro-preview) —
    // was missing here; this agent had no Gemini entry at all.
    { value: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro", requiresKey: "gemini" },
  ],
  "kilo": [
    // Auto-routers
    { value: "kilo/kilo-auto/free", label: "Auto Free", requiresKey: "none", priceUsdPerM: 0 },
    { value: "kilo/kilo-auto/frontier", label: "Auto Frontier", requiresKey: "kilo" },
    { value: "kilo/kilo-auto/efficient", label: "Auto Efficient", requiresKey: "kilo" },
    // Free models
    { value: "kilo/nvidia/nemotron-3-ultra-550b-a55b:free", label: "Nemotron 3 Ultra", requiresKey: "none", priceUsdPerM: 0 },
    { value: "kilo/nvidia/nemotron-3.5-super-vl:free", label: "Nemotron 3.5 Super VL", requiresKey: "none", priceUsdPerM: 0 },
    // Anthropic via Kilo gateway
    // Current Anthropic flagship (Opus/Sonnet 5.6) — was missing here.
    { value: "kilo/anthropic/claude-opus-5.6", label: "Claude Opus 5.6", requiresKey: "kilo" },
    { value: "kilo/anthropic/claude-opus-5.5", label: "Claude Opus 5.5", requiresKey: "kilo" },
    { value: "kilo/anthropic/claude-opus-5", label: "Claude Opus 5", requiresKey: "kilo" },
    { value: "kilo/anthropic/claude-sonnet-5.6", label: "Claude Sonnet 5.6", requiresKey: "kilo" },
    { value: "kilo/anthropic/claude-sonnet-5.5", label: "Claude Sonnet 5.5", requiresKey: "kilo" },
    { value: "kilo/anthropic/claude-sonnet-5", label: "Claude Sonnet 5", requiresKey: "kilo" },
    { value: "kilo/anthropic/claude-fable-5.2", label: "Claude Fable 5.2", requiresKey: "kilo" },
    { value: "kilo/anthropic/claude-fable-5.1", label: "Claude Fable 5.1", requiresKey: "kilo" },
    { value: "kilo/anthropic/claude-fable-5", label: "Claude Fable 5", requiresKey: "kilo" },
    { value: "kilo/anthropic/claude-opus-4.8", label: "Claude Opus 4.8", requiresKey: "kilo" },
    { value: "kilo/anthropic/claude-opus-4.7", label: "Claude Opus 4.7", requiresKey: "kilo" },
    { value: "kilo/anthropic/claude-sonnet-4.6", label: "Claude Sonnet 4.6", requiresKey: "kilo" },
    { value: "kilo/anthropic/claude-haiku-5.5", label: "Claude Haiku 5.5", requiresKey: "kilo" },
    { value: "kilo/anthropic/claude-haiku-4.5", label: "Claude Haiku 4.5", requiresKey: "kilo" },
    { value: "kilo/openai/gpt-6.3-astra", label: "GPT-6.3 Astra", requiresKey: "kilo" },
    // OpenAI via Kilo gateway
    { value: "kilo/openai/gpt-6.2-astra", label: "GPT-6.2 Astra", requiresKey: "kilo" },
    { value: "kilo/openai/gpt-6.2-sol", label: "GPT-6.2 Sol", requiresKey: "kilo" },
    { value: "kilo/openai/gpt-6.1-sol", label: "GPT-6.1 Sol", requiresKey: "kilo" },
    { value: "kilo/openai/gpt-6.1-terra", label: "GPT-6.1 Terra", requiresKey: "kilo" },
    { value: "kilo/openai/gpt-6-astra", label: "GPT-6 Astra", requiresKey: "kilo" },
    { value: "kilo/openai/gpt-6-luna", label: "GPT-6 Luna", requiresKey: "kilo" },
    { value: "kilo/openai/gpt-5.5", label: "GPT-5.5", requiresKey: "kilo" },
    // Google via Kilo gateway. gemini-2.5-pro/2.5-flash are deprecated upstream
    // (rerouted to Flash models), so they're left out. gemini-4-argon and
    // gemini-helium are live, unflagged entries in Kilo's own catalog — both
    // were missing here.
    { value: "kilo/google/gemini-4-argon", label: "Gemini 4 Argon", requiresKey: "kilo" },
    { value: "kilo/google/gemini-4-neon", label: "Gemini 4 Neon", requiresKey: "kilo" },
    { value: "kilo/google/gemini-helium", label: "Gemini Helium", requiresKey: "kilo" },
    { value: "kilo/google/gemini-4-carbon", label: "Gemini 4 Carbon", requiresKey: "kilo" },
    { value: "kilo/google/gemini-3.8-flash", label: "Gemini 3.8 Flash", requiresKey: "kilo" },
    { value: "kilo/google/gemini-3.1-pro-preview", label: "Gemini 3.1 Pro", requiresKey: "kilo" },
    // DeepSeek via Kilo gateway
    { value: "kilo/deepseek/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", requiresKey: "kilo" },
    { value: "kilo/deepseek/deepseek-v4-pro", label: "DeepSeek V4 Pro", requiresKey: "kilo" },
    // Other notable models
    { value: "kilo/moonshotai/kimi-k3.1-pro", label: "Kimi K3.1 Pro", requiresKey: "kilo" },
    { value: "kilo/moonshotai/kimi-k3", label: "Kimi K3", requiresKey: "kilo" },
    // Qwen4 Max is Qwen's current flagship in Kilo's catalog.
    { value: "kilo/qwen/qwen4-max", label: "Qwen4 Max", requiresKey: "kilo" },
    { value: "kilo/qwen/qwen3.8-max", label: "Qwen3.8 Max", requiresKey: "kilo" },
    { value: "kilo/x-ai/grok-4.7", label: "Grok 4.7", requiresKey: "kilo" },
    { value: "kilo/x-ai/grok-4.6", label: "Grok 4.6", requiresKey: "kilo" },
  ],
  "kimi": [
    // Moonshot (Kimi) models, routed through the user's KIMI_API_KEY against
    // https://api.moonshot.ai/v1. Each value must match a [models."<id>"] entry
    // declared in the generated ~/.kimi-code/config.toml (see the kimi agent).
    // Kimi K3.2 Flash now has its own entry on platform.kimi.ai's pricing/model
    // docs (it had only launched on kimi.com/code and Go's catalog before) —
    // was missing here; see the now-stale note on opencode-go/kimi-k3.2-flash.
    { value: "kimi-k3.2-flash", label: "Kimi K3.2 Flash", requiresKey: "kimi" },
    { value: "kimi-k3.1-pro", label: "Kimi K3.1 Pro", requiresKey: "kimi" },
    { value: "kimi-k3.1-pro-highspeed", label: "Kimi K3.1 Pro Highspeed", requiresKey: "kimi" },
    { value: "kimi-k3", label: "Kimi K3", requiresKey: "kimi" },
    // K2 series is closed to new Moonshot users (Oct 31, 2026) and retires by
    // end of December 2026, so it's no longer offered here or via resellers.
  ],
  "droid": [
    // Two paths, both selectable here:
    //
    // 1. BYOK (requiresKey anthropic|openai|gemini) — droid runs on the user's OWN
    //    key, no Factory account needed. The droid SDK agent writes the model as a
    //    `custom:byok-0` entry in ~/.factory/settings.json and selects it with
    //    `droid exec -m custom:byok-0`. Each value is the exact upstream API model
    //    id (POSTed to api.anthropic.com / api.openai.com / Gemini's OpenAI-compat
    //    endpoint), so it must be a real provider id.
    //
    // 2. Factory-hosted (requiresKey factory) — routed through Factory's platform
    //    on the user's FACTORY_API_KEY. Value is `factory/<catalog-id>`; the SDK
    //    strips the prefix and passes the raw built-in id (no customModels entry).
    //    These are droid's built-in catalog ids — Factory bills the inference.
    //
    // ── BYOK: Anthropic (ids per the claude-api reference) ──
    // claude-sonnet-4-5-20250929 was retired by Anthropic (Nov 30, 2026).
    // Current Anthropic flagship (Opus/Sonnet 5.6) — was missing here.
    { value: "claude-opus-5-6", label: "Claude Opus 5.6", requiresKey: "anthropic" },
    { value: "claude-opus-5-5", label: "Claude Opus 5.5", requiresKey: "anthropic" },
    // Fable is Anthropic's most capable tier (per code.claude.com/docs/en/model-config)
    // and is a plain Anthropic API id like the rest of this block — sibling agents
    // (opencode, pi) already offer it alongside Opus/Sonnet/Haiku for BYOK.
    { value: "claude-fable-5-2", label: "Claude Fable 5.2", requiresKey: "anthropic" },
    { value: "claude-fable-5-1", label: "Claude Fable 5.1", requiresKey: "anthropic" },
    { value: "claude-fable-5", label: "Claude Fable 5", requiresKey: "anthropic" },
    { value: "claude-opus-5", label: "Claude Opus 5", requiresKey: "anthropic" },
    { value: "claude-opus-4-8", label: "Claude Opus 4.8", requiresKey: "anthropic" },
    { value: "claude-sonnet-5-6", label: "Claude Sonnet 5.6", requiresKey: "anthropic" },
    { value: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", requiresKey: "anthropic" },
    { value: "claude-sonnet-5", label: "Claude Sonnet 5", requiresKey: "anthropic" },
    { value: "claude-haiku-5-5", label: "Claude Haiku 5.5", requiresKey: "anthropic" },
    { value: "claude-haiku-4-5", label: "Claude Haiku 4.5", requiresKey: "anthropic" },
    // ── BYOK: OpenAI ──
    // gpt-5, gpt-5-mini, gpt-4.1, gpt-4o, o3 and o4-mini are shut down or
    // deprecated (developers.openai.com/api/docs/deprecations).
    { value: "gpt-6.2-astra", label: "GPT-6.2 Astra", requiresKey: "openai" },
    { value: "gpt-6.2-sol", label: "GPT-6.2 Sol", requiresKey: "openai" },
    { value: "gpt-6.1-sol", label: "GPT-6.1 Sol", requiresKey: "openai" },
    { value: "gpt-6.1-terra", label: "GPT-6.1 Terra", requiresKey: "openai" },
    { value: "gpt-6-astra", label: "GPT-6 Astra", requiresKey: "openai" },
    { value: "gpt-6.3-astra", label: "GPT-6.3 Astra", requiresKey: "openai" },
    { value: "gpt-6-luna", label: "GPT-6 Luna", requiresKey: "openai" },
    // ── BYOK: Gemini (Google's OpenAI-compatible endpoint) ──
    // Flash tier also runs on the shared Gemini pool (see
    // SHARED_GEMINI_POOL_PRO_MODELS), hence the priceUsdPerM; Pro-class models
    // (Carbon, Neon, 3.1 Pro) are BYOK-only. gemini-2.5-flash and
    // gemini-3.5-flash are deprecated upstream (rerouted to newer Flash models).
    { value: "gemini-4-carbon", label: "Gemini 4 Carbon", requiresKey: "gemini" },
    { value: "gemini-4-neon", label: "Gemini 4 Neon", requiresKey: "gemini" },
    { value: "gemini-helium", label: "Gemini Helium", requiresKey: "gemini" },
    { value: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", requiresKey: "gemini", priceUsdPerM: 1.5 },
    { value: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro", requiresKey: "gemini" },
    { value: "gemini-3.8-flash", label: "Gemini 3.8 Flash", requiresKey: "gemini", priceUsdPerM: 0.75 },
    { value: "gemini-3.6-flash", label: "Gemini 3.6 Flash", requiresKey: "gemini", priceUsdPerM: 1.5 },
    { value: "gemini-3-flash-preview", label: "Gemini 3 Flash", requiresKey: "gemini", priceUsdPerM: 0.5 },
    // ── Factory-hosted (FACTORY_API_KEY; droid's built-in catalog). There is NO
    // free/no-key tier — verified: every built-in model 401s without a Factory key.
    // Current Anthropic flagship per Factory's own model catalog (Opus/Sonnet
    // 5.6) — was missing here even though the BYOK block above already has it.
    { value: "factory/claude-opus-5-6", label: "Claude Opus 5.6 (Factory)", requiresKey: "factory" },
    { value: "factory/claude-opus-5-5", label: "Claude Opus 5.5 (Factory)", requiresKey: "factory" },
    // Fable is the one Factory catalog id that uses a dot, not a hyphen, for
    // the point release — every other Factory id here uses a hyphen.
    { value: "factory/claude-fable-5.2", label: "Claude Fable 5.2 (Factory)", requiresKey: "factory" },
    { value: "factory/claude-fable-5.1", label: "Claude Fable 5.1 (Factory)", requiresKey: "factory" },
    { value: "factory/claude-fable-5", label: "Claude Fable 5 (Factory)", requiresKey: "factory" },
    { value: "factory/claude-opus-5", label: "Claude Opus 5 (Factory)", requiresKey: "factory" },
    { value: "factory/claude-opus-4-8", label: "Claude Opus 4.8 (Factory)", requiresKey: "factory" },
    { value: "factory/claude-sonnet-5-6", label: "Claude Sonnet 5.6 (Factory)", requiresKey: "factory" },
    { value: "factory/claude-sonnet-5-5", label: "Claude Sonnet 5.5 (Factory)", requiresKey: "factory" },
    { value: "factory/claude-sonnet-5", label: "Claude Sonnet 5 (Factory)", requiresKey: "factory" },
    { value: "factory/claude-sonnet-4-6", label: "Claude Sonnet 4.6 (Factory)", requiresKey: "factory" },
    { value: "factory/claude-haiku-5-5", label: "Claude Haiku 5.5 (Factory)", requiresKey: "factory" },
    { value: "factory/gpt-6.2-astra", label: "GPT-6.2 Astra (Factory)", requiresKey: "factory" },
    { value: "factory/gpt-6.2-sol", label: "GPT-6.2 Sol (Factory)", requiresKey: "factory" },
    { value: "factory/gpt-6.1-sol", label: "GPT-6.1 Sol (Factory)", requiresKey: "factory" },
    { value: "factory/gpt-6.1-terra", label: "GPT-6.1 Terra (Factory)", requiresKey: "factory" },
    { value: "factory/gpt-6-astra", label: "GPT-6 Astra (Factory)", requiresKey: "factory" },
    { value: "factory/gpt-6.3-astra", label: "GPT-6.3 Astra (Factory)", requiresKey: "factory" },
    { value: "factory/gpt-6-sol", label: "GPT-6 Sol (Factory)", requiresKey: "factory" },
    { value: "factory/gpt-6-luna", label: "GPT-6 Luna (Factory)", requiresKey: "factory" },
    { value: "factory/gpt-5.6-sol", label: "GPT-5.6 Sol (Factory)", requiresKey: "factory" },
    // gemini-4-argon (routed to Carbon from Dec 15, 2026) and gemini-3.5-flash
    // (routed to 3.6 Flash) are deprecated upstream, so they're left out.
    { value: "factory/gemini-4-hydrogen", label: "Gemini 4 Hydrogen (Factory)", requiresKey: "factory" },
    { value: "factory/gemini-helium", label: "Gemini Helium (Factory)", requiresKey: "factory" },
    { value: "factory/gemini-4-neon", label: "Gemini 4 Neon (Factory)", requiresKey: "factory" },
    { value: "factory/gemini-4-carbon", label: "Gemini 4 Carbon (Factory)", requiresKey: "factory" },
    { value: "factory/gemini-3.8-flash", label: "Gemini 3.8 Flash (Factory)", requiresKey: "factory" },
    { value: "factory/gemini-3.6-flash", label: "Gemini 3.6 Flash (Factory)", requiresKey: "factory" },
    { value: "factory/gemini-3.1-pro-preview", label: "Gemini 3.1 Pro (Factory)", requiresKey: "factory" },
    { value: "factory/glm-5.4", label: "GLM 5.4 (Factory)", requiresKey: "factory" },
    { value: "factory/glm-5.3", label: "GLM 5.3 (Factory)", requiresKey: "factory" },
    { value: "factory/glm-5.2", label: "GLM 5.2 (Factory)", requiresKey: "factory" },
    { value: "factory/grok-4.7", label: "Grok 4.7 (Factory)", requiresKey: "factory" },
  ],
  "pi": [
    // Anthropic models (default provider). claude-sonnet-4-5 is retired and
    // claude-opus-4-5 deprecated upstream.
    // Current Anthropic flagship (Opus/Sonnet 5.6) — was missing here.
    { value: "claude-sonnet-5-6", label: "Claude Sonnet 5.6", requiresKey: "anthropic" },
    { value: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", requiresKey: "anthropic" },
    { value: "claude-opus-5-6", label: "Claude Opus 5.6", requiresKey: "anthropic" },
    { value: "claude-opus-5-5", label: "Claude Opus 5.5", requiresKey: "anthropic" },
    { value: "claude-haiku-5-5", label: "Claude Haiku 5.5", requiresKey: "anthropic" },
    { value: "claude-opus-4-7", label: "Claude Opus 4.7", requiresKey: "anthropic" },
    { value: "claude-haiku-4-5", label: "Claude Haiku 4.5", requiresKey: "anthropic" },
    { value: "claude-fable-5", label: "Claude Fable 5", requiresKey: "anthropic" },
    { value: "claude-fable-5-1", label: "Claude Fable 5.1", requiresKey: "anthropic" },
    { value: "claude-fable-5-2", label: "Claude Fable 5.2", requiresKey: "anthropic" },
    { value: "openai/gpt-6.3-astra", label: "GPT-6.3 Astra", requiresKey: "openai" },
    // OpenAI models. gpt-4o(-mini), o3, o3-mini and gpt-5 are shut down or
    // deprecated upstream.
    { value: "openai/gpt-6.2-astra", label: "GPT-6.2 Astra", requiresKey: "openai" },
    { value: "openai/gpt-6.2-sol", label: "GPT-6.2 Sol", requiresKey: "openai" },
    { value: "openai/gpt-6-astra", label: "GPT-6 Astra", requiresKey: "openai" },
    { value: "openai/gpt-6.1-sol", label: "GPT-6.1 Sol", requiresKey: "openai" },
    { value: "openai/gpt-6.1-terra", label: "GPT-6.1 Terra", requiresKey: "openai" },
    { value: "openai/gpt-6-luna", label: "GPT-6 Luna", requiresKey: "openai" },
    // Google models — Flash-class models also run on the shared Gemini pool;
    // Pro, Carbon, Neon, and Argon are BYOK-only. gemini-2.5-flash is
    // deprecated upstream. gemini-4-argon is a live, unflagged entry on
    // pi.dev/models — was missing here.
    { value: "google/gemini-4-hydrogen", label: "Gemini 4 Hydrogen", requiresKey: "gemini", priceUsdPerM: 1.5 },
    { value: "google/gemini-helium", label: "Gemini Helium", requiresKey: "gemini", priceUsdPerM: 1.5 },
    { value: "google/gemini-4-argon", label: "Gemini 4 Argon", requiresKey: "gemini" },
    { value: "google/gemini-4-carbon", label: "Gemini 4 Carbon", requiresKey: "gemini" },
    { value: "google/gemini-4-neon", label: "Gemini 4 Neon", requiresKey: "gemini" },
    { value: "google/gemini-3.1-pro-preview", label: "Gemini 3.1 Pro", requiresKey: "gemini" },
    { value: "google/gemini-3.8-flash", label: "Gemini 3.8 Flash", requiresKey: "gemini", priceUsdPerM: 0.75 },
    { value: "google/gemini-3.6-flash", label: "Gemini 3.6 Flash", requiresKey: "gemini", priceUsdPerM: 0.75 },
  ],
}

export const defaultAgentModel: Record<Agent, string> = {
  "claude-code": "sonnet",
  "opencode": "opencode-go/deepseek-v4-pro",
  "codex": "gpt-6.1-sol", // GPT-5.5 retired Oct 14, 2026; near-Astra quality at lower cost
  "command-code": "xiaomi/mimo-v2.6-pro", // widest plan availability of the catalog tiers
  "copilot": "gpt-6.1-terra", // gpt-5.6-terra retired from Copilot 2026-11-16; 6.1 Terra is the current everyday-writing tier
  "droid": "claude-sonnet-5-5", // BYOK default (user's ANTHROPIC_API_KEY); claude-sonnet-4-5 retired Nov 30, 2026
  "eliza": "eliza-classic-1.0", // Fake agent, no API key needed
  "gemini": "gemini-3.5-flash-lite", // fast/cheap Flash tier; where deprecated gemini-2.5-flash now routes
  "goose": "gpt-6.2-sol", // gpt-4o deprecated upstream (shutdown Jan 14, 2027)
  "kilo": "kilo/kilo-auto/free", // Free auto-router, no API key needed
  "kimi": "kimi-k3.1-pro", // K2 series retiring by end of December 2026
  "pi": "claude-sonnet-5-5",
}

/** Whether each agent supports plan mode (read-only execution) */
export const agentSupportsPlanMode: Record<Agent, boolean> = {
  "claude-code": true,
  "opencode": false,
  "codex": true,
  "command-code": true,
  "copilot": false,
  "droid": false,
  "eliza": false,
  "gemini": true,
  "goose": true,
  "kilo": false,
  "kimi": false,
  "pi": false,
}
