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
  // kimi-k2.7-code dropped from Go's catalog; kimi-k3.1-pro (the post-trained
  // successor to K3) is the live replacement (removed below too).
  "opencode-go/kimi-k3.1-pro",
  // mimo-v2.5(-pro) renamed to v2.6 upstream; the flash tier is the one
  // cleared for the shared pool (the newly-restored pro tier isn't added here).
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
    // Curated OpenCode Go models (opencode-go/ prefix), runnable on the
    // server-shared Go subscription key. Shown first when OPENCODE_API_KEY is
    // available. These route through Go, not Zen — see SHARED_OPENCODE_ALLOWED.
    // priceUsdPerM is the input $/M-token rate from OpenCode's published Go rate card.
    // GLM-5.2 deprecated upstream (Nov 19, 2026) and dropped from Go's catalog —
    // GLM-5.4 (Z.ai's current flagship, launched Nov 23, 2026) is now the live
    // successor, with 5.3 still offered alongside it.
    { value: "opencode-go/glm-5.4", label: "GLM-5.4", requiresKey: "opencode" },
    { value: "opencode-go/glm-5.3", label: "GLM-5.3", requiresKey: "opencode", priceUsdPerM: 1.4 },
    { value: "opencode-go/kimi-k3.1-pro", label: "Kimi K3.1 Pro", requiresKey: "opencode" },
    { value: "opencode-go/kimi-k3", label: "Kimi K3", requiresKey: "opencode", priceUsdPerM: 3 },
    // kimi-k2.7-code dropped from Go's catalog — kimi-k3.1-pro above is the
    // live successor.
    // Renamed upstream from v2.5(-pro) to v2.6; Go's catalog has since added
    // back a "pro" tier for v2.6 alongside flash.
    { value: "opencode-go/mimo-v2.6-pro", label: "MiMo v2.6 Pro", requiresKey: "opencode" },
    { value: "opencode-go/mimo-v2.6-flash", label: "MiMo v2.6 Flash", requiresKey: "opencode", priceUsdPerM: 0.14 },
    { value: "opencode-go/minimax-m4", label: "MiniMax M4", requiresKey: "opencode" },
    { value: "opencode-go/minimax-m3", label: "MiniMax M3", requiresKey: "opencode", priceUsdPerM: 0.3 },
    { value: "opencode-go/qwen3.8-max", label: "Qwen3.8 Max", requiresKey: "opencode", priceUsdPerM: 2 },
    // Renamed upstream from Qwen3.6 Plus to Qwen3.7 Plus in Go's catalog.
    { value: "opencode-go/qwen3.7-plus", label: "Qwen3.7 Plus", requiresKey: "opencode", priceUsdPerM: 0.4 },
    { value: "opencode-go/deepseek-v4-pro", label: "DeepSeek V4 Pro", requiresKey: "opencode", priceUsdPerM: 0.66 },
    { value: "opencode-go/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", requiresKey: "opencode", priceUsdPerM: 0.15 },

    // Remaining paid models — route through OpenCode Zen (pay-as-you-go credits).
    // Preserve original order, excluding duplicates.
    // claude-sonnet-4-5 retired on the Claude API Nov 30, 2026 (see
    // platform.claude.com/docs/en/about-claude/model-deprecations) — removed;
    // claude-sonnet-5-5 below is the recommended replacement.
    { value: "opencode/claude-sonnet-4-6", label: "Claude Sonnet 4.6", requiresKey: "opencode" },
    { value: "opencode/claude-sonnet-5", label: "Claude Sonnet 5", requiresKey: "opencode" },
    { value: "opencode/claude-sonnet-5-5", label: "Claude Sonnet 5.5", requiresKey: "opencode" },
    { value: "opencode/claude-haiku-4-5", label: "Claude Haiku 4.5", requiresKey: "opencode" },
    { value: "opencode/claude-haiku-5-5", label: "Claude Haiku 5.5", requiresKey: "opencode" },
    { value: "opencode/claude-opus-4-5", label: "Claude Opus 4.5", requiresKey: "opencode" },
    { value: "opencode/claude-opus-4-6", label: "Claude Opus 4.6", requiresKey: "opencode" },
    { value: "opencode/claude-opus-4-7", label: "Claude Opus 4.7", requiresKey: "opencode" },
    { value: "opencode/claude-opus-4-8", label: "Claude Opus 4.8", requiresKey: "opencode" },
    { value: "opencode/claude-opus-5", label: "Claude Opus 5", requiresKey: "opencode" },
    { value: "opencode/claude-opus-5-5", label: "Claude Opus 5.5", requiresKey: "opencode" },
    { value: "opencode/claude-fable-5", label: "Claude Fable 5", requiresKey: "opencode" },
    { value: "opencode/claude-fable-5-1", label: "Claude Fable 5.1", requiresKey: "opencode" },
    { value: "opencode/claude-fable-5-2", label: "Claude Fable 5.2", requiresKey: "opencode" },
    { value: "opencode/gpt-5", label: "GPT-5", requiresKey: "opencode" },
    { value: "opencode/gpt-5-nano", label: "GPT-5 Nano", requiresKey: "opencode" },
    // gpt-5.4 retired platform-wide Aug 31, 2026 (replaced by gpt-6.1-sol) — unlike
    // gpt-5.5, whose retirement is scoped to ChatGPT sign-in only, so it stays.
    { value: "opencode/gpt-5.5", label: "GPT-5.5", requiresKey: "opencode" },
    { value: "opencode/gpt-5.6-sol", label: "GPT-5.6 Sol", requiresKey: "opencode" },
    { value: "opencode/gpt-5.6-terra", label: "GPT-5.6 Terra", requiresKey: "opencode" },
    { value: "opencode/gpt-5.6-luna", label: "GPT-5.6 Luna", requiresKey: "opencode" },
    { value: "opencode/gpt-6-astra", label: "GPT-6 Astra", requiresKey: "opencode" },
    { value: "opencode/gpt-6.1-sol", label: "GPT-6.1 Sol", requiresKey: "opencode" },
    // Current OpenAI flagships per OpenCode Zen's own catalog — was missing here.
    // GPT-6.3 Astra (Dec 11, 2026) is now ahead of 6.2 Astra/Sol.
    { value: "opencode/gpt-6.3-astra", label: "GPT-6.3 Astra", requiresKey: "opencode" },
    { value: "opencode/gpt-6.2-astra", label: "GPT-6.2 Astra", requiresKey: "opencode" },
    { value: "opencode/gpt-6.2-sol", label: "GPT-6.2 Sol", requiresKey: "opencode" },
    // gemini-3-flash and gemini-3.1-pro are not in OpenCode's Zen catalog —
    // Zen only ever carried the numbered Flash tiers below plus the Gemini 4
    // Argon/Carbon/Hydrogen/Neon tiers and Helium; there is no Zen "pro" tier at all.
    { value: "opencode/gemini-3.5-flash", label: "Gemini 3.5 Flash", requiresKey: "opencode" },
    { value: "opencode/gemini-3.8-flash", label: "Gemini 3.8 Flash", requiresKey: "opencode" },
    { value: "opencode/gemini-4-argon", label: "Gemini 4 Argon", requiresKey: "opencode" },
    // Current-gen Google tiers per Zen's own catalog, alongside Argon — were missing here.
    { value: "opencode/gemini-4-carbon", label: "Gemini 4 Carbon", requiresKey: "opencode" },
    { value: "opencode/gemini-4-hydrogen", label: "Gemini 4 Hydrogen", requiresKey: "opencode" },
    // Gemini Helium is also in Zen's catalog, alongside Argon/Carbon/Hydrogen/Neon — was missing here.
    { value: "opencode/gemini-helium", label: "Gemini Helium", requiresKey: "opencode" },
    // Gemini 4 Neon is Zen's current flagship Google tier (listed ahead of
    // Argon/Carbon/Hydrogen in Zen's own catalog) — was missing here.
    { value: "opencode/gemini-4-neon", label: "Gemini 4 Neon", requiresKey: "opencode" },
    // Anthropic direct models — route to Anthropic on the user's own Anthropic key
    // claude-sonnet-4-5 retired on the Claude API Nov 30, 2026 — removed;
    // claude-sonnet-5-5 below is the recommended replacement.
    { value: "anthropic/claude-sonnet-4-6", label: "Claude Sonnet 4.6", requiresKey: "anthropic" },
    { value: "anthropic/claude-sonnet-5", label: "Claude Sonnet 5", requiresKey: "anthropic" },
    { value: "anthropic/claude-sonnet-5-5", label: "Claude Sonnet 5.5", requiresKey: "anthropic" },
    { value: "anthropic/claude-haiku-4-5", label: "Claude Haiku 4.5", requiresKey: "anthropic" },
    { value: "anthropic/claude-haiku-5-5", label: "Claude Haiku 5.5", requiresKey: "anthropic" },
    { value: "anthropic/claude-opus-4-5", label: "Claude Opus 4.5", requiresKey: "anthropic" },
    { value: "anthropic/claude-opus-4-6", label: "Claude Opus 4.6", requiresKey: "anthropic" },
    { value: "anthropic/claude-opus-4-7", label: "Claude Opus 4.7", requiresKey: "anthropic" },
    { value: "anthropic/claude-opus-4-8", label: "Claude Opus 4.8", requiresKey: "anthropic" },
    { value: "anthropic/claude-opus-5", label: "Claude Opus 5", requiresKey: "anthropic" },
    { value: "anthropic/claude-opus-5-5", label: "Claude Opus 5.5", requiresKey: "anthropic" },
    { value: "anthropic/claude-fable-5", label: "Claude Fable 5", requiresKey: "anthropic" },
    { value: "anthropic/claude-fable-5-1", label: "Claude Fable 5.1", requiresKey: "anthropic" },
    { value: "anthropic/claude-fable-5-2", label: "Claude Fable 5.2", requiresKey: "anthropic" },
    // OpenAI direct models — route to OpenAI on the user's own OpenAI key
    { value: "openai/gpt-3.5-turbo", label: "GPT-3.5 Turbo", requiresKey: "openai" },
    { value: "openai/gpt-4", label: "GPT-4", requiresKey: "openai" },
    { value: "openai/gpt-4-turbo", label: "GPT-4 Turbo", requiresKey: "openai" },
    { value: "openai/gpt-4.1", label: "GPT-4.1", requiresKey: "openai" },
    { value: "openai/gpt-4.1-mini", label: "GPT-4.1 Mini", requiresKey: "openai" },
    { value: "openai/gpt-4.1-nano", label: "GPT-4.1 Nano", requiresKey: "openai" },
    { value: "openai/gpt-4o", label: "GPT-4o", requiresKey: "openai" },
    { value: "openai/gpt-4o-mini", label: "GPT-4o Mini", requiresKey: "openai" },
    { value: "openai/gpt-5", label: "GPT-5", requiresKey: "openai" },
    { value: "openai/gpt-5-mini", label: "GPT-5 Mini", requiresKey: "openai" },
    { value: "openai/gpt-5-nano", label: "GPT-5 Nano", requiresKey: "openai" },
    { value: "openai/gpt-5-pro", label: "GPT-5 Pro", requiresKey: "openai" },
    { value: "openai/gpt-5.1", label: "GPT-5.1", requiresKey: "openai" },
    { value: "openai/gpt-5.2", label: "GPT-5.2", requiresKey: "openai" },
    { value: "openai/gpt-6-astra", label: "GPT-6 Astra", requiresKey: "openai" },
    { value: "openai/gpt-6.1-sol", label: "GPT-6.1 Sol", requiresKey: "openai" },
    { value: "openai/o1", label: "o1", requiresKey: "openai" },
    { value: "openai/o1-pro", label: "o1 Pro", requiresKey: "openai" },
    { value: "openai/o3", label: "o3", requiresKey: "openai" },
    { value: "openai/o3-mini", label: "o3 Mini", requiresKey: "openai" },
    { value: "openai/o3-pro", label: "o3 Pro", requiresKey: "openai" },
    { value: "openai/o4-mini", label: "o4 Mini", requiresKey: "openai" },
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
    // Current Z.ai flagship (Loop Transformer architecture, launched Nov 23, 2026),
    // ahead of GLM-5.3 — see https://commandcode.ai/docs/reference/cli/models.
    { value: "zai-org/GLM-5.4", label: "GLM-5.4", requiresKey: "commandcode" },
    { value: "zai-org/GLM-5.3", label: "GLM-5.3", requiresKey: "commandcode" },
    { value: "z-ai/glm-5.3-flash", label: "GLM-5.3 Flash", requiresKey: "commandcode" },
    { value: "deepseek/deepseek-v4-pro", label: "DeepSeek V4 Pro", requiresKey: "commandcode" },
    { value: "deepseek/deepseek-v4-flash", label: "DeepSeek V4 Flash", requiresKey: "commandcode" },
    // Catalog's current default model (per Command Code's own CLI docs).
    { value: "deepseek/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", requiresKey: "commandcode" },
    { value: "moonshotai/Kimi-K3.1-Pro", label: "Kimi K3.1 Pro", requiresKey: "commandcode" },
    { value: "moonshotai/Kimi-K3", label: "Kimi K3", requiresKey: "commandcode" },
    { value: "moonshotai/Kimi-K2.7-Code", label: "Kimi K2.7 Code", requiresKey: "commandcode" },
    { value: "MiniMaxAI/MiniMax-M3", label: "MiniMax M3", requiresKey: "commandcode" },
    // Current MiniMax flagship, listed under a separate lowercase `minimax/`
    // namespace in the catalog (distinct from the `MiniMaxAI/` ids above).
    { value: "minimax/minimax-m4", label: "MiniMax M4", requiresKey: "commandcode" },
    // Current Qwen flagship (per Command Code's own model catalog).
    { value: "Qwen/Qwen4-Max", label: "Qwen 4 Max", requiresKey: "commandcode" },
    { value: "Qwen/Qwen3.8-Max", label: "Qwen 3.8 Max", requiresKey: "commandcode" },
    { value: "Qwen/Qwen3.8-Flash", label: "Qwen 3.8 Flash", requiresKey: "commandcode" },
    { value: "nvidia/nemotron-3-ultra-550b-a55b", label: "Nemotron 3 Ultra", requiresKey: "commandcode" },
    // ── Anthropic (Pro plan and above) ──
    { value: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", requiresKey: "commandcode" },
    { value: "claude-sonnet-5", label: "Claude Sonnet 5", requiresKey: "commandcode" },
    { value: "claude-opus-5-5", label: "Claude Opus 5.5", requiresKey: "commandcode" },
    { value: "claude-fable-5-1", label: "Claude Fable 5.1", requiresKey: "commandcode" },
    { value: "claude-fable-5-2", label: "Claude Fable 5.2", requiresKey: "commandcode" },
    { value: "claude-haiku-5-5", label: "Claude Haiku 5.5", requiresKey: "commandcode" },
    { value: "claude-haiku-4-5", label: "Claude Haiku 4.5", requiresKey: "commandcode" },
    // ── OpenAI (Pro plan and above) ──
    // GPT-6.3 Astra (Dec 11, 2026) is the current OpenAI flagship, ahead of 6.2 Astra.
    { value: "gpt-6.3-astra", label: "GPT-6.3 Astra", requiresKey: "commandcode" },
    { value: "gpt-6.2-astra", label: "GPT-6.2 Astra", requiresKey: "commandcode" },
    { value: "gpt-6.2-sol", label: "GPT-6.2 Sol", requiresKey: "commandcode" },
    { value: "gpt-6.1-sol", label: "GPT-6.1 Sol", requiresKey: "commandcode" },
    { value: "gpt-6.1-terra", label: "GPT-6.1 Terra", requiresKey: "commandcode" },
    { value: "gpt-6-astra", label: "GPT-6 Astra", requiresKey: "commandcode" },
    { value: "gpt-6-sol", label: "GPT-6 Sol", requiresKey: "commandcode" },
    { value: "gpt-6-luna", label: "GPT-6 Luna", requiresKey: "commandcode" },
    { value: "gpt-5.3-codex", label: "GPT-5.3 Codex", requiresKey: "commandcode" },
    // ── Google (Pro plan and above) ──
    // Current Google flagship per Command Code's own model catalog, alongside
    // Carbon/Argon — was missing here.
    { value: "google/gemini-4-neon", label: "Gemini 4 Neon", requiresKey: "commandcode" },
    // Also in Command Code's own catalog, alongside Neon/Carbon/Argon — was missing here.
    { value: "google/gemini-helium", label: "Gemini Helium", requiresKey: "commandcode" },
    { value: "google/gemini-4-carbon", label: "Gemini 4 Carbon", requiresKey: "commandcode" },
    { value: "google/gemini-4-argon", label: "Gemini 4 Argon", requiresKey: "commandcode" },
    { value: "google/gemini-3.8-flash", label: "Gemini 3.8 Flash", requiresKey: "commandcode" },
    { value: "google/gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite", requiresKey: "commandcode" },
  ],
  "codex": [
    // GPT-5.5 retired from Codex/ChatGPT sign-in (Oct 14, 2026) — see
    // https://learn.chatgpt.com/docs/models. GPT-6.3 Astra (launched Dec 11,
    // 2026) is the current flagship, ahead of GPT-6.2 Astra/Sol; GPT-6.1
    // Sol/Terra and GPT-6 Astra/Luna are still offered. There is no
    // "GPT-6 Sol" — the Sol tier only ships as 6.1+.
    { value: "gpt-6.3-astra", label: "GPT-6.3 Astra", requiresKey: "openai" },
    { value: "gpt-6.2-astra", label: "GPT-6.2 Astra", requiresKey: "openai" },
    { value: "gpt-6.2-sol", label: "GPT-6.2 Sol", requiresKey: "openai" },
    { value: "gpt-6.1-sol", label: "GPT-6.1 Sol", requiresKey: "openai" },
    { value: "gpt-6.1-terra", label: "GPT-6.1 Terra", requiresKey: "openai" },
    { value: "gpt-6-astra", label: "GPT-6 Astra", requiresKey: "openai" },
    { value: "gpt-6-luna", label: "GPT-6 Luna", requiresKey: "openai" },
    { value: "gpt-5.5", label: "GPT-5.5 (API key only)", requiresKey: "openai" },
  ],
  "copilot": [
    { value: "auto", label: "Auto", requiresKey: "github" },
    { value: "claude-fable-5.2", label: "Claude Fable 5.2", requiresKey: "github" },
    { value: "claude-fable-5.1", label: "Claude Fable 5.1", requiresKey: "github" },
    // Claude Fable 5 (bare) retired from Copilot Dec 14, 2026 — see
    // "Upcoming deprecation of selected GitHub Copilot models in December"
    // (github.blog/changelog). Fable 5.1/5.2 above are its replacements.
    { value: "claude-sonnet-5.5", label: "Claude Sonnet 5.5", requiresKey: "github" },
    { value: "claude-sonnet-5", label: "Claude Sonnet 5", requiresKey: "github" },
    { value: "claude-sonnet-4.6", label: "Claude Sonnet 4.6", requiresKey: "github" },
    { value: "claude-opus-5.5", label: "Claude Opus 5.5", requiresKey: "github" },
    // Claude Opus 5 (bare) retired from Copilot 2026-11-16 with no annual-plan
    // exception (unlike Opus 4.8 below) — see "Model retirement history" on
    // GitHub's supported-models docs. Don't re-add without that table listing it.
    { value: "claude-opus-4.8", label: "Claude Opus 4.8", requiresKey: "github" },
    { value: "claude-haiku-5.5", label: "Claude Haiku 5.5", requiresKey: "github" },
    { value: "claude-haiku-4.5", label: "Claude Haiku 4.5", requiresKey: "github" },
    // Current OpenAI flagships per GitHub's own supported-models docs.
    // GPT-6.3 Astra (Dec 11, 2026) is now ahead of 6.2 Astra/Sol.
    { value: "gpt-6.3-astra", label: "GPT-6.3 Astra", requiresKey: "github" },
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
    { value: "gpt-5.3-codex", label: "GPT-5.3 Codex", requiresKey: "github" },
    // Gemini 3.8 Flash / Gemini 4 Argon retired from Copilot Dec 14, 2026
    // (→ Gemini 4 Hydrogen / Gemini 4 Carbon below) — see the same December
    // deprecation changelog cited above.
    { value: "gemini-4-neon", label: "Gemini 4 Neon", requiresKey: "github" },
    // Gemini Helium is GA in GitHub's own supported-models docs, alongside
    // Carbon/Hydrogen/Neon — was missing here.
    { value: "gemini-helium", label: "Gemini Helium", requiresKey: "github" },
    { value: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", requiresKey: "github" },
    { value: "gemini-4-carbon", label: "Gemini 4 Carbon", requiresKey: "github" },
    // MAI-Code-1.1-Flash retired from Copilot Dec 18, 2026 (no annual-plan
    // exception) — see "Model retirement history" on GitHub's supported-models
    // docs; MAI Code 2 / MAI Code 2 Flash below are its replacements.
    { value: "mai-code-2", label: "MAI Code 2", requiresKey: "github" },
    { value: "mai-code-2-flash", label: "MAI Code 2 Flash", requiresKey: "github" },
    // Kimi K3 retired from Copilot Dec 14, 2026; Kimi K3.1 Pro (the
    // replacement GitHub's changelog initially listed as "to be announced")
    // went GA on Copilot Dec 15, 2026.
    { value: "kimi-k3.1-pro", label: "Kimi K3.1 Pro", requiresKey: "github" },
    { value: "grok-4.7", label: "Grok 4.7", requiresKey: "github" },
    // Grok 4.6 retired from Copilot Dec 14, 2026 — both 4.5 and 4.7 remain GA.
    { value: "grok-4.5", label: "Grok 4.5", requiresKey: "github" },
  ],
  "gemini": [
    // The Gemini CLI only exposes these 4 model aliases (see
    // geminicli.com/docs/cli/model) — the 3.x/4.x point releases offered
    // directly by other agents' Gemini integrations (droid, pi, ...) aren't
    // valid --model values here. Default first, then Flash tier, then Pro.
    // Flash-tier priceUsdPerM is the input $/M rate — these run on the shared
    // Gemini pool (see SHARED_GEMINI_POOL_PRO_MODELS). Pro is BYOK-only, so it
    // gets no label — its cost isn't drawn from our shared key.
    { value: "gemini-2.5-flash", label: "Gemini 2.5 Flash", requiresKey: "gemini", priceUsdPerM: 0.3 },
    { value: "gemini-3-flash-preview", label: "Gemini 3 Flash", requiresKey: "gemini", priceUsdPerM: 0.5 },
    { value: "gemini-2.5-pro", label: "Gemini 2.5 Pro", requiresKey: "gemini" },
    { value: "gemini-3-pro-preview", label: "Gemini 3 Pro", requiresKey: "gemini" },
  ],
  "goose": [
    { value: "gpt-4o", label: "GPT-4o", requiresKey: "openai" },
    { value: "gpt-4-turbo", label: "GPT-4 Turbo", requiresKey: "openai" },
    { value: "gpt-6.1-sol", label: "GPT-6.1 Sol", requiresKey: "openai" },
    // Current OpenAI flagship (launched Dec 11, 2026).
    { value: "gpt-6.3-astra", label: "GPT-6.3 Astra", requiresKey: "openai" },
    // claude-sonnet-4-5 retired on the Claude API Nov 30, 2026 (see
    // platform.claude.com/docs/en/about-claude/model-deprecations) —
    // claude-sonnet-5-5 below is the recommended replacement.
    { value: "claude-opus-4-5", label: "Claude Opus 4.5", requiresKey: "anthropic" },
    { value: "claude-opus-4-7", label: "Claude Opus 4.7", requiresKey: "anthropic" },
    { value: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", requiresKey: "anthropic" },
    { value: "claude-opus-5-5", label: "Claude Opus 5.5", requiresKey: "anthropic" },
  ],
  "kilo": [
    // Auto-routers
    { value: "kilo/kilo-auto/free", label: "Auto Free", requiresKey: "none", priceUsdPerM: 0 },
    { value: "kilo/kilo-auto/frontier", label: "Auto Frontier", requiresKey: "kilo" },
    { value: "kilo/kilo-auto/efficient", label: "Auto Efficient", requiresKey: "kilo" },
    // Free models
    { value: "kilo/nvidia/nemotron-3-ultra-550b-a55b:free", label: "Nemotron 3 Ultra", requiresKey: "none", priceUsdPerM: 0 },
    // Anthropic via Kilo gateway
    { value: "kilo/anthropic/claude-opus-5.5", label: "Claude Opus 5.5", requiresKey: "kilo" },
    { value: "kilo/anthropic/claude-sonnet-5", label: "Claude Sonnet 5", requiresKey: "kilo" },
    { value: "kilo/anthropic/claude-fable-5", label: "Claude Fable 5", requiresKey: "kilo" },
    // Fable 5.1 is Kilo's current top Fable tier — Kilo's catalog hasn't added
    // Fable 5.2 yet (unlike direct-Anthropic agents above).
    { value: "kilo/anthropic/claude-fable-5.1", label: "Claude Fable 5.1", requiresKey: "kilo" },
    { value: "kilo/anthropic/claude-opus-4.8", label: "Claude Opus 4.8", requiresKey: "kilo" },
    { value: "kilo/anthropic/claude-opus-4.7", label: "Claude Opus 4.7", requiresKey: "kilo" },
    { value: "kilo/anthropic/claude-sonnet-4.6", label: "Claude Sonnet 4.6", requiresKey: "kilo" },
    { value: "kilo/anthropic/claude-haiku-4.5", label: "Claude Haiku 4.5", requiresKey: "kilo" },
    // OpenAI via Kilo gateway
    // Current OpenAI flagship (launched Dec 11, 2026), per Kilo's own gateway catalog.
    { value: "kilo/openai/gpt-6.3-astra", label: "GPT-6.3 Astra", requiresKey: "kilo" },
    { value: "kilo/openai/gpt-6-astra", label: "GPT-6 Astra", requiresKey: "kilo" },
    { value: "kilo/openai/gpt-6.1-sol", label: "GPT-6.1 Sol", requiresKey: "kilo" },
    // gpt-5.4 retired platform-wide Aug 31, 2026 (replaced by gpt-6.1-sol) — unlike
    // gpt-5.5, whose retirement is scoped to ChatGPT sign-in only, so it stays.
    { value: "kilo/openai/gpt-5.5", label: "GPT-5.5", requiresKey: "kilo" },
    // Google via Kilo gateway
    // Current Google flagship per Kilo's own gateway catalog — was missing here.
    { value: "kilo/google/gemini-4-neon", label: "Gemini 4 Neon", requiresKey: "kilo" },
    { value: "kilo/google/gemini-3.8-flash", label: "Gemini 3.8 Flash", requiresKey: "kilo" },
    { value: "kilo/google/gemini-3.1-pro-preview", label: "Gemini 3.1 Pro", requiresKey: "kilo" },
    { value: "kilo/google/gemini-2.5-pro", label: "Gemini 2.5 Pro", requiresKey: "kilo" },
    { value: "kilo/google/gemini-2.5-flash", label: "Gemini 2.5 Flash", requiresKey: "kilo" },
    // DeepSeek via Kilo gateway — V4.1 Flash is Kilo's top-ranked DeepSeek tier
    // on its own leaderboard (was missing here); V4 Pro ranks far lower but stays.
    { value: "kilo/deepseek/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", requiresKey: "kilo" },
    { value: "kilo/deepseek/deepseek-v4-pro", label: "DeepSeek V4 Pro", requiresKey: "kilo" },
    // Other notable models
    { value: "kilo/moonshotai/kimi-k3", label: "Kimi K3", requiresKey: "kilo" },
    { value: "kilo/moonshotai/kimi-k2.6", label: "Kimi K2.6", requiresKey: "kilo" },
    // Qwen's flagship (2.4T MoE) per Kilo's own model catalog. "Qwen3 Coder"
    // doesn't appear anywhere in Kilo's catalog (removed below).
    { value: "kilo/qwen/qwen3.8-max", label: "Qwen3.8 Max", requiresKey: "kilo" },
    // Grok 4.7 is now live in Kilo's gateway catalog, alongside 4.6.
    { value: "kilo/x-ai/grok-4.7", label: "Grok 4.7", requiresKey: "kilo" },
    { value: "kilo/x-ai/grok-4.6", label: "Grok 4.6", requiresKey: "kilo" },
  ],
  "kimi": [
    // Moonshot (Kimi) models, routed through the user's KIMI_API_KEY against
    // https://api.moonshot.ai/v1. Each value must match a [models."<id>"] entry
    // declared in the generated ~/.kimi-code/config.toml (see the kimi agent).
    { value: "kimi-k3.1-pro", label: "Kimi K3.1 Pro", requiresKey: "kimi" },
    { value: "kimi-k3", label: "Kimi K3", requiresKey: "kimi" },
    { value: "kimi-k2.7-code", label: "Kimi K2.7 Code", requiresKey: "kimi" },
    { value: "kimi-k2.7-code-highspeed", label: "Kimi K2.7 Code Highspeed", requiresKey: "kimi" },
    { value: "kimi-k2.6", label: "Kimi K2.6", requiresKey: "kimi" },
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
    { value: "claude-opus-5-5", label: "Claude Opus 5.5", requiresKey: "anthropic" },
    // Fable is Anthropic's most capable tier (per code.claude.com/docs/en/model-config)
    // and is a plain Anthropic API id like the rest of this block — sibling agents
    // (opencode, pi) already offer it alongside Opus/Sonnet/Haiku for BYOK.
    { value: "claude-fable-5-2", label: "Claude Fable 5.2", requiresKey: "anthropic" },
    { value: "claude-fable-5-1", label: "Claude Fable 5.1", requiresKey: "anthropic" },
    { value: "claude-fable-5", label: "Claude Fable 5", requiresKey: "anthropic" },
    { value: "claude-opus-5", label: "Claude Opus 5", requiresKey: "anthropic" },
    { value: "claude-opus-4-8", label: "Claude Opus 4.8", requiresKey: "anthropic" },
    { value: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", requiresKey: "anthropic" },
    { value: "claude-sonnet-5", label: "Claude Sonnet 5", requiresKey: "anthropic" },
    // claude-sonnet-4-5-20250929 retired on the Claude API Nov 30, 2026 (see
    // platform.claude.com/docs/en/about-claude/model-deprecations) — requests
    // now 404. claude-sonnet-5-5 above is the recommended replacement.
    { value: "claude-haiku-5-5", label: "Claude Haiku 5.5", requiresKey: "anthropic" },
    { value: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5", requiresKey: "anthropic" },
    // ── BYOK: OpenAI ──
    // Astra is OpenAI's most capable model (API Access confirmed per
    // learn.chatgpt.com/docs/models) — present for every other agent's OpenAI
    // BYOK/direct list (codex, opencode, pi) but was missing here.
    { value: "gpt-6-astra", label: "GPT-6 Astra", requiresKey: "openai" },
    // GPT-6.2 Astra/Sol are the current OpenAI flagships (confirmed via
    // learn.chatgpt.com/docs/models) — already present on every other
    // agent's OpenAI BYOK/direct list (codex, command-code, copilot, pi) but
    // were missing here.
    // Current OpenAI flagship (launched Dec 11, 2026), confirmed via
    // learn.chatgpt.com/docs/models.
    { value: "gpt-6.3-astra", label: "GPT-6.3 Astra", requiresKey: "openai" },
    { value: "gpt-6.2-astra", label: "GPT-6.2 Astra", requiresKey: "openai" },
    { value: "gpt-6.2-sol", label: "GPT-6.2 Sol", requiresKey: "openai" },
    { value: "gpt-6.1-sol", label: "GPT-6.1 Sol", requiresKey: "openai" },
    { value: "gpt-5", label: "GPT-5", requiresKey: "openai" },
    { value: "gpt-5-mini", label: "GPT-5 Mini", requiresKey: "openai" },
    { value: "gpt-4.1", label: "GPT-4.1", requiresKey: "openai" },
    { value: "gpt-4o", label: "GPT-4o", requiresKey: "openai" },
    { value: "o3", label: "o3", requiresKey: "openai" },
    { value: "o4-mini", label: "o4 Mini", requiresKey: "openai" },
    // ── BYOK: Gemini (Google's OpenAI-compatible endpoint) ──
    // Flash tier also runs on the shared Gemini pool (see
    // SHARED_GEMINI_POOL_PRO_MODELS), hence the priceUsdPerM; Pro is BYOK-only.
    // Gemini 4 Neon is the current Google flagship (per docs.factory.com/docs/models),
    // already offered Factory-hosted below — was missing from BYOK.
    { value: "gemini-4-neon", label: "Gemini 4 Neon", requiresKey: "gemini" },
    // Gemini Helium is also in Factory's own model catalog, alongside
    // Neon/Hydrogen/Carbon/Argon — was missing from BYOK.
    { value: "gemini-helium", label: "Gemini Helium", requiresKey: "gemini" },
    // Current Google flagship alongside Neon, per docs.factory.com/docs/models — was missing from BYOK.
    { value: "gemini-4-carbon", label: "Gemini 4 Carbon", requiresKey: "gemini" },
    { value: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro", requiresKey: "gemini" },
    { value: "gemini-2.5-flash", label: "Gemini 2.5 Flash", requiresKey: "gemini", priceUsdPerM: 0.3 },
    { value: "gemini-3.5-flash", label: "Gemini 3.5 Flash", requiresKey: "gemini", priceUsdPerM: 0.3 },
    { value: "gemini-3.8-flash", label: "Gemini 3.8 Flash", requiresKey: "gemini", priceUsdPerM: 0.75 },
    { value: "gemini-3.6-flash", label: "Gemini 3.6 Flash", requiresKey: "gemini", priceUsdPerM: 1.5 },
    { value: "gemini-3-flash-preview", label: "Gemini 3 Flash", requiresKey: "gemini", priceUsdPerM: 0.5 },
    // ── Factory-hosted (FACTORY_API_KEY; droid's built-in catalog). There is NO
    // free/no-key tier — verified: every built-in model 401s without a Factory key.
    { value: "factory/claude-opus-5-5", label: "Claude Opus 5.5 (Factory)", requiresKey: "factory" },
    // Fable is the one Factory catalog id that uses a dot, not a hyphen, for
    // the point release — every other Factory id here uses a hyphen.
    { value: "factory/claude-fable-5.2", label: "Claude Fable 5.2 (Factory)", requiresKey: "factory" },
    { value: "factory/claude-fable-5.1", label: "Claude Fable 5.1 (Factory)", requiresKey: "factory" },
    { value: "factory/claude-fable-5", label: "Claude Fable 5 (Factory)", requiresKey: "factory" },
    { value: "factory/claude-opus-4-8", label: "Claude Opus 4.8 (Factory)", requiresKey: "factory" },
    { value: "factory/claude-sonnet-5-5", label: "Claude Sonnet 5.5 (Factory)", requiresKey: "factory" },
    { value: "factory/claude-sonnet-4-6", label: "Claude Sonnet 4.6 (Factory)", requiresKey: "factory" },
    { value: "factory/claude-haiku-5-5", label: "Claude Haiku 5.5 (Factory)", requiresKey: "factory" },
    { value: "factory/gpt-6-astra", label: "GPT-6 Astra (Factory)", requiresKey: "factory" },
    // GPT-6.2 Astra/Sol are now in Factory's own model catalog (docs.factory.com/docs/models),
    // alongside the 6.1/6 generation below — were missing here.
    // GPT-6.3 Astra (Dec 11, 2026) is the current flagship, ahead of 6.2 Astra.
    { value: "factory/gpt-6.3-astra", label: "GPT-6.3 Astra (Factory)", requiresKey: "factory" },
    { value: "factory/gpt-6.2-astra", label: "GPT-6.2 Astra (Factory)", requiresKey: "factory" },
    { value: "factory/gpt-6.2-sol", label: "GPT-6.2 Sol (Factory)", requiresKey: "factory" },
    { value: "factory/gpt-6.1-sol", label: "GPT-6.1 Sol (Factory)", requiresKey: "factory" },
    // Terra is the GPT-6.1 tier's other sibling alongside Sol (same generation,
    // optimized for writing/vision/computer-use) — listed in Factory's own
    // model table but was missing here.
    { value: "factory/gpt-6.1-terra", label: "GPT-6.1 Terra (Factory)", requiresKey: "factory" },
    // Flagship per Factory's own "choosing your model" docs, alongside Astra/Sol above.
    { value: "factory/gpt-6-luna", label: "GPT-6 Luna (Factory)", requiresKey: "factory" },
    { value: "factory/gpt-5.6-sol", label: "GPT-5.6 Sol (Factory)", requiresKey: "factory" },
    // Gemini 4 Hydrogen is the Google section's current flagship in Factory's
    // own model catalog (lowest multiplier, default reasoning tier), alongside
    // Carbon/Argon — all three were missing here.
    { value: "factory/gemini-4-hydrogen", label: "Gemini 4 Hydrogen (Factory)", requiresKey: "factory" },
    // Gemini Helium is also in Factory's own model catalog (same 0.6x
    // multiplier tier as Hydrogen) — was missing here.
    { value: "factory/gemini-helium", label: "Gemini Helium (Factory)", requiresKey: "factory" },
    { value: "factory/gemini-4-carbon", label: "Gemini 4 Carbon (Factory)", requiresKey: "factory" },
    { value: "factory/gemini-4-argon", label: "Gemini 4 Argon (Factory)", requiresKey: "factory" },
    // Neon is Factory's fourth premium Gemini 4 tier per the same catalog — was missing here.
    { value: "factory/gemini-4-neon", label: "Gemini 4 Neon (Factory)", requiresKey: "factory" },
    { value: "factory/gemini-3.8-flash", label: "Gemini 3.8 Flash (Factory)", requiresKey: "factory" },
    { value: "factory/gemini-3.5-flash", label: "Gemini 3.5 Flash (Factory)", requiresKey: "factory" },
    { value: "factory/gemini-3.1-pro-preview", label: "Gemini 3.1 Pro (Factory)", requiresKey: "factory" },
    // Current Z.ai flagship (Loop Transformer architecture, launched Nov 23,
    // 2026), per Factory's own model catalog, alongside GLM 5.2 below.
    { value: "factory/glm-5.4", label: "GLM 5.4 (Factory)", requiresKey: "factory" },
    { value: "factory/glm-5.2", label: "GLM 5.2 (Factory)", requiresKey: "factory" },
    { value: "factory/grok-4.7", label: "Grok 4.7 (Factory)", requiresKey: "factory" },
  ],
  "pi": [
    // Anthropic models (default provider)
    // claude-sonnet-4-5 retired on the Claude API Nov 30, 2026 (see
    // platform.claude.com/docs/en/about-claude/model-deprecations) — removed;
    // claude-sonnet-5-5 below is the recommended replacement.
    { value: "claude-opus-4-5", label: "Claude Opus 4.5", requiresKey: "anthropic" },
    { value: "claude-opus-4-7", label: "Claude Opus 4.7", requiresKey: "anthropic" },
    { value: "claude-haiku-4-5", label: "Claude Haiku 4.5", requiresKey: "anthropic" },
    { value: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", requiresKey: "anthropic" },
    { value: "claude-opus-5-5", label: "Claude Opus 5.5", requiresKey: "anthropic" },
    { value: "claude-haiku-5-5", label: "Claude Haiku 5.5", requiresKey: "anthropic" },
    { value: "claude-fable-5", label: "Claude Fable 5", requiresKey: "anthropic" },
    { value: "claude-fable-5-1", label: "Claude Fable 5.1", requiresKey: "anthropic" },
    { value: "claude-fable-5-2", label: "Claude Fable 5.2", requiresKey: "anthropic" },
    // OpenAI models
    { value: "openai/gpt-4o", label: "GPT-4o", requiresKey: "openai" },
    { value: "openai/gpt-4o-mini", label: "GPT-4o Mini", requiresKey: "openai" },
    { value: "openai/o3", label: "o3", requiresKey: "openai" },
    { value: "openai/o3-mini", label: "o3 Mini", requiresKey: "openai" },
    { value: "openai/gpt-5", label: "GPT-5", requiresKey: "openai" },
    // Current flagships per Pi's own model catalog.
    { value: "openai/gpt-6.3-astra", label: "GPT-6.3 Astra", requiresKey: "openai" },
    { value: "openai/gpt-6.2-astra", label: "GPT-6.2 Astra", requiresKey: "openai" },
    { value: "openai/gpt-6.2-sol", label: "GPT-6.2 Sol", requiresKey: "openai" },
    { value: "openai/gpt-6-astra", label: "GPT-6 Astra", requiresKey: "openai" },
    { value: "openai/gpt-6.1-sol", label: "GPT-6.1 Sol", requiresKey: "openai" },
    { value: "openai/gpt-6.1-terra", label: "GPT-6.1 Terra", requiresKey: "openai" },
    // Google models — Flash also runs on the shared Gemini pool; Pro, Argon,
    // Carbon, and Neon are BYOK-only. Hydrogen is the new Flash-class flagship
    // (replaces 3.8 Flash per Google's announcement) — was missing here.
    { value: "google/gemini-4-hydrogen", label: "Gemini 4 Hydrogen", requiresKey: "gemini", priceUsdPerM: 1.5 },
    // Gemini Helium is also in Pi's own model catalog, at the same $1.5/M
    // input rate as Hydrogen — was missing here.
    { value: "google/gemini-helium", label: "Gemini Helium", requiresKey: "gemini", priceUsdPerM: 1.5 },
    { value: "google/gemini-4-argon", label: "Gemini 4 Argon", requiresKey: "gemini" },
    { value: "google/gemini-4-carbon", label: "Gemini 4 Carbon", requiresKey: "gemini" },
    // Current Google flagship per Pi's own model catalog, alongside
    // Argon/Carbon/Hydrogen above — was missing here.
    { value: "google/gemini-4-neon", label: "Gemini 4 Neon", requiresKey: "gemini" },
    { value: "google/gemini-3.1-pro-preview", label: "Gemini 3.1 Pro", requiresKey: "gemini" },
    { value: "google/gemini-2.5-flash", label: "Gemini 2.5 Flash", requiresKey: "gemini", priceUsdPerM: 0.3 },
    { value: "google/gemini-3.8-flash", label: "Gemini 3.8 Flash", requiresKey: "gemini", priceUsdPerM: 0.75 },
  ],
}

/** Default model per agent */
export const defaultAgentModel: Record<Agent, string> = {
  "claude-code": "sonnet",
  "opencode": "opencode-go/deepseek-v4-pro", // general coder tier; mimo-v2.6-pro is also back in Go's catalog (see above)
  "codex": "gpt-6.1-sol", // GPT-5.5 retired Oct 14, 2026; near-Astra quality at lower cost
  "command-code": "xiaomi/mimo-v2.6-pro", // widest plan availability of the catalog tiers
  "copilot": "gpt-6.1-terra", // gpt-5.6-terra retired from Copilot 2026-11-16; 6.1 Terra is the current everyday-writing tier
  "droid": "claude-sonnet-5-5", // BYOK default (user's ANTHROPIC_API_KEY); claude-sonnet-4-5 retired Nov 30, 2026
  "eliza": "eliza-classic-1.0", // Fake agent, no API key needed
  "gemini": "gemini-2.5-flash", // fast/cheap Flash tier; one of only 4 ids the Gemini CLI accepts
  "goose": "gpt-4o",
  "kilo": "kilo/kilo-auto/free", // Free auto-router, no API key needed
  "kimi": "kimi-k2.7-code",
  "pi": "claude-sonnet-5-5", // claude-sonnet-4-5 retired on the Claude API Nov 30, 2026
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
