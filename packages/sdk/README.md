# Background Agents SDK

A TypeScript SDK for running AI coding agents (Claude, Codex, Command Code, Copilot, Droid, Gemini, Goose, Kilo, Kimi, OpenCode, Pi) in secure [Daytona](https://daytona.io) sandboxes. Designed for background execution with polling-based event streaming.

```typescript
import { Daytona } from "@daytonaio/sdk"
import { createSession } from "@background-agents/sdk"

const daytona = new Daytona({ apiKey: process.env.DAYTONA_API_KEY })
const sandbox = await daytona.create()

const session = await createSession("claude", {
  sandbox,
  env: { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY! }
})

await session.start("Refactor the auth module")

// Poll for events (read first, then check `running` so the final events aren't missed)
while (true) {
  const { events, running } = await session.getEvents()
  for (const event of events) {
    if (event.type === "token") process.stdout.write(event.text)
  }
  if (!running) break
  await new Promise(r => setTimeout(r, 1000))
}

await sandbox.delete()
```

## Release notes

### Unreleased

- Long prompts no longer fail to launch. For agents that declare
  `capabilities.supportsStdinPrompt` (Claude, Codex, Gemini, Pi and Droid), a background turn
  sends the prompt, including any `history`, to the CLI on stdin from a file
  in the sandbox instead of as a command-line argument, so it isn't limited by
  Linux's 128 KiB single-argument cap. A prompt starting with `/skill-name`
  still runs that skill in Claude (and `/command` prompts behave the same in
  Gemini and Pi). Other agents keep the argument (Kimi's CLI has no stdin
  input), and when
  history would push the command past that cap, the oldest history messages
  are dropped and replaced with an "[N earlier messages omitted]" note.
- New optional fields: `AgentCapabilities.supportsStdinPrompt` and
  `RunOptions.promptFromStdin` (see [Adding agents](./ADDING_AGENTS.md)).
  Custom `jobs` implementations opt in with `SandboxJobs.supportsStdin`;
  without it the prompt stays an argument.

### 0.1.3

- `getSnapshot()` is read-only: it derives the native session ID from output
  without saving session metadata. Hosts that need persisted bookkeeping should
  use `getEvents()` or `poll()`. Starting a later turn can recover the native ID
  from the prior output, including from a cold SDK instance.
- `cancel({ writeMetadata: false })` terminates an already-launched job and
  verifies process-group/cgroup exit without writing session or job markers.
  This option is for hosts holding exclusive execution ownership on a full disk.
  It does not fence a future launch and rejects when no job handle is available;
  hosts must then stop the sandbox. Default cancellation keeps its durable fence.

## Features

- **Secure sandboxed execution** — Agents run in isolated Daytona sandboxes
- **Background execution** — Start agents, poll for events, survive restarts
- **Unified API** — One interface for [Claude](https://docs.anthropic.com/en/docs/claude-code), [Codex](https://developers.openai.com/codex/cli), [Command Code](https://commandcode.ai/docs), [Copilot](https://docs.github.com/en/copilot), [Droid](https://docs.factory.ai/cli/), [Gemini](https://geminicli.com/docs/), [Goose](https://block.github.io/goose/docs/), [Kilo](https://kilo.codes/docs/), [Kimi](https://code.kimi.com/), [OpenCode](https://opencode.ai/docs/), and [Pi](https://github.com/badlogic/pi-mono/tree/main/packages/coding-agent)
- **Zero-friction setup** — Provider CLI auto-installed in sandbox
- **Session persistence** — Resume conversations across runs and restarts

---

## Provider support

| Provider | Status | Auth |
|----------|--------|------|
| [Claude](https://docs.anthropic.com/en/docs/claude-code) | ✅ | `ANTHROPIC_API_KEY` or `CLAUDE_CODE_CREDENTIALS` |
| [Codex](https://developers.openai.com/codex/cli) | ✅ | `OPENAI_API_KEY` or `CODEX_CREDENTIALS` |
| [Command Code](https://commandcode.ai/docs) | ✅ | `COMMAND_CODE_API_KEY` |
| [Copilot](https://docs.github.com/en/copilot) | ✅ | `COPILOT_GITHUB_TOKEN` |
| [Droid](https://docs.factory.ai/cli/) | ✅ | `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` / `GEMINI_API_KEY` (BYOK), or `FACTORY_API_KEY` for Factory-hosted models |
| [Gemini](https://geminicli.com/docs/) | ✅ | `GEMINI_API_KEY` |
| [Goose](https://block.github.io/goose/docs/) | ✅ | Provider-specific (e.g. `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`) |
| [Kilo](https://kilo.codes/docs/) | ✅ | `KILO_API_KEY` or none (free models available) |
| [Kimi](https://code.kimi.com/) | ✅ | `KIMI_API_KEY` |
| [OpenCode](https://opencode.ai/docs/) | ✅ | `OPENCODE_API_KEY` or none (free models available) |
| [Pi](https://github.com/badlogic/pi-mono/tree/main/packages/coding-agent) | ✅ | Provider-specific (e.g. `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`) |
| Eliza | ✅ | None (deterministic test agent) |

### CLI reference commands

| Provider | CLI Command |
|----------|-------------|
| Claude | `claude -p --output-format stream-json --verbose --dangerously-skip-permissions -- "prompt"` |
| Codex | `codex exec --json --skip-git-repo-check --yolo -- "prompt"` |
| Command Code | `commandcode --output-format json --skip-onboarding --trust --no-auto-update --yolo --model <model> -p "prompt"` |
| Copilot | `copilot -p "prompt" --output-format=json --silent --autopilot` |
| Droid | `droid exec --output-format stream-json --auto high -m custom:byok-0 "prompt"` (BYOK model is written to `~/.factory/settings.json`; `-m` only carries a model id directly for `factory/<id>` models) |
| Gemini | `gemini --output-format stream-json --skip-trust --yolo -p "prompt"` |
| Goose | `goose run --output-format stream-json --text "prompt"` |
| Kilo | `kilo run --format json --auto -- "prompt" 2>&1` |
| Kimi | `kimi -m <model> --output-format stream-json -p "prompt"` |
| OpenCode | `opencode run --format json --print-logs --log-level ERROR -- "prompt" 2>&1` |
| Pi | `pi --mode json -p "prompt"` |
| Eliza | Built-in deterministic agent (no CLI) |

---

## Prerequisites

A [Daytona](https://daytona.io) API key for secure sandboxed execution.

```bash
export DAYTONA_API_KEY=dtn_your_api_key
```

---

## Installation

```bash
npm install @background-agents/sdk @daytonaio/sdk
```

---

## Quick start

```typescript
import { Daytona } from "@daytonaio/sdk"
import { createSession } from "@background-agents/sdk"

// 1. Create sandbox
const daytona = new Daytona({ apiKey: process.env.DAYTONA_API_KEY })
const sandbox = await daytona.create()

// 2. Create session
const session = await createSession("claude", {
  sandbox,
  env: { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY! },
  model: "sonnet",
  systemPrompt: "You are a helpful coding assistant.",
})

// 3. Start a task
await session.start("Create a hello world script")

// 4. Poll for events (read first, then check `running` so the terminal `end` event isn't missed)
while (true) {
  const { events, running } = await session.getEvents()
  for (const event of events) {
    if (event.type === "token") process.stdout.write(event.text)
    if (event.type === "tool_start") console.log(`\n[Tool: ${event.name}]`)
    if (event.type === "end") console.log("\nDone.")
  }
  if (!running) break
  await new Promise(r => setTimeout(r, 1000))
}

// 5. Cleanup
await sandbox.delete()
```

---

## Restart-tolerant workflows

The SDK is designed for long-running tasks that may outlive your server process. Persist `sandbox.id` and `session.id`, then reattach after restart.

```typescript
import { Daytona } from "@daytonaio/sdk"
import { createSession, getSession } from "@background-agents/sdk"

const daytona = new Daytona({ apiKey: process.env.DAYTONA_API_KEY! })
const sandbox = await daytona.create()

// Start a task
const session = await createSession("claude", {
  sandbox,
  env: { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY! },
  model: "sonnet",
})
await session.start("Do a long-running refactor...")

// Persist these IDs, then exit
const sandboxId = sandbox.id
const sessionId = session.id  // Save this to reattach later

// --- After restart ---

// Reattach to existing session
const restoredSandbox = await daytona.get(sandboxId)
const restoredSession = await getSession(sessionId, { sandbox: restoredSandbox })

// Continue polling
const { events, running } = await restoredSession.getEvents()
for (const event of events) {
  if (event.type === "token") process.stdout.write(event.text)
}

// Cancel if needed
await restoredSession.cancel()
```

---

## API reference

### `createSession(provider, options)`

Creates a session. The provider CLI is installed automatically.

```typescript
const session = await createSession("claude", {
  sandbox,                                    // Daytona sandbox
  env: { ANTHROPIC_API_KEY: "sk-..." },      // Environment variables
  model: "sonnet",                            // Optional: model name
  systemPrompt: "You are helpful.",           // Optional: system prompt
})
```

### `session.start(prompt)`

Starts a background task. Returns immediately with a `TurnHandle` (`{ executionId, pid, outputFile }`).

```typescript
const { executionId, pid, outputFile } = await session.start("Your task here")
```

### Per-turn reasoning effort

`reasoningEffort` sets the reasoning effort for a session or for a single turn. It is separate from `planMode`.

```typescript
const session = await createSession("codex", { sandbox, model: "gpt-6.1-sol", reasoningEffort: "low" })
await session.start("Investigate this failure", { reasoningEffort: "high" })
```

The value is passed to the agent's own flag (for example `--effort` for Claude and `model_reasoning_effort` for Codex). `"default"` sends no flag, so the CLI keeps its own setting. `getReasoningEffortCapability(agent, model).levels` lists the levels offered for a model. Values aren't validated: like an unknown model, an unsupported level is left to the CLI.

### `session.getEvents()`

Polls for new events since last call.

```typescript
const { events, running, sessionId, cursor, runPhase } = await session.getEvents()
// events:    Event[]        - new events since last poll
// running:   boolean        - true if the agent is still running
// sessionId: string | null  - provider session id (once known)
// cursor:    string         - opaque pagination cursor for the next poll
// runPhase:  "idle" | "starting" | "running" | "stopped"
```

### `session.isRunning()`

Returns `true` while the agent is running.

### `session.cancel()`

Stops a running (or not-yet-started) task. It resolves only after cancellation
is confirmed — a transport or metadata error isn't proof the agent stopped, so
retain the session id and retry inspection/cancellation rather than starting a
replacement concurrently.

### `getSession(sessionId, options)`

Reattaches to an existing session by ID.

```typescript
const session = await getSession(
  sessionId,   // session.id from createSession()
  { sandbox }
)
```

---

## Event types

| Event | Description | Fields |
|-------|-------------|--------|
| `session` | Session started | `id: string` |
| `token` | Streamed text | `text: string` |
| `tool_start` | Tool invoked | `name: string`, `input?: unknown` |
| `tool_delta` | Tool streaming | `text: string` |
| `tool_end` | Tool finished | `output?: string` |
| `end` | Task complete | `error?: string` |
| `agent_crashed` | Process crashed | `message?: string`, `output?: string` |

```typescript
type Event =
  | { type: "session"; id: string }
  | { type: "token"; text: string }
  | { type: "tool_start"; name: string; input?: unknown }
  | { type: "tool_delta"; text: string }
  | { type: "tool_end"; output?: string }
  | { type: "end"; error?: string }
  | { type: "agent_crashed"; message?: string; output?: string }
```

---

## Model selection

| Provider | Example | Docs |
|----------|---------|------|
| **Claude** | `model: "sonnet"`, `model: "opus"`, `model: "haiku"` | [Claude Code](https://code.claude.com/docs/en/model-config#model-aliases) |
| **Codex** | `model: "gpt-6.1-sol"` (Backgrounder default), `model: "gpt-6-astra"`, `model: "gpt-6-luna"`, `model: "gpt-5.5"`; `gpt-5.5` was retired from ChatGPT subscription sign-in, but is still available via `OPENAI_API_KEY` | [Codex CLI models](https://learn.chatgpt.com/docs/models) |
| **Command Code** | `model: "xiaomi/mimo-v2.6-pro"`, `model: "claude-sonnet-5"`, `model: "deepseek/deepseek-v4-flash"` | [Command Code models](https://commandcode.ai/docs/reference/cli/models) |
| **Copilot** | `model: "claude-sonnet-5"`, `model: "gpt-6.1-sol"`, `model: "gpt-6.1-terra"` | [GitHub Copilot](https://docs.github.com/en/copilot) |
| **Droid** | `model: "claude-sonnet-5-5"` (BYOK, default), `model: "gpt-6.2-sol"`, `model: "factory/<id>"` (Factory-hosted) | [Factory Droid](https://docs.factory.ai/cli/) |
| **Gemini** | `model: "gemini-3.5-flash-lite"` (Backgrounder default), `model: "gemini-3-flash-preview"`, `model: "gemini-3.8-flash"`, `model: "gemini-3.1-pro-preview"` | [Gemini CLI model](https://geminicli.com/docs/cli/model) |
| **Goose** | `model: "gpt-6.2-sol"`, `model: "claude-sonnet-5-5"`, `model: "claude-opus-4-7"` | [Goose providers](https://goose-docs.ai/docs/getting-started/providers/) |
| **Kilo** | `model: "kilo/kilo-auto/free"`, `model: "kilo/anthropic/claude-opus-4.7"` | [Kilo](https://kilo.codes/docs/) |
| **Kimi** | `model: "kimi-k3.1-pro"` (default), `model: "kimi-k3.1-pro-highspeed"`, `model: "kimi-k3"` | [Kimi Code](https://code.kimi.com/) |
| **OpenCode** | `model: "opencode/big-pickle"` (free), `model: "anthropic/claude-sonnet-5-5"` | [OpenCode models](https://opencode.ai/docs/models/) |
| **Pi** | `model: "claude-sonnet-5-5"`, `model: "openai/gpt-6.2-sol"`, `model: "google/gemini-3.1-pro-preview"` | [Pi CLI models](https://pi.dev/models) |

---

## How it works

1. **Sandbox** — Create a Daytona sandbox for isolated execution
2. **CLI install** — Provider CLI is installed in the sandbox automatically
3. **Background execution** — Agent runs as a detached background job (via [`@background-agents/sandbox-jobs`](../sandbox-jobs), using `setsid` + a cgroup), outputs to a log file. Agents that support it get the prompt on stdin from a file, so prompt size isn't capped by the command line
4. **Polling** — SDK polls the log file for new JSON events
5. **Completion** — An `exit` file (holding the process exit code) signals when the agent finishes
6. **Cleanup** — You call `sandbox.delete()` when done

```
┌─────────────┐     ┌──────────────────────────────────────┐
│   Your App  │────▶│          Daytona Sandbox             │
│             │     │  ┌─────────────┐    ┌─────────────┐  │
│  (polling)  │◀────│  │  Log File   │◀───│  Agent CLI  │  │
│             │     │  └─────────────┘    └─────────────┘  │
└─────────────┘     └──────────────────────────────────────┘
```

---

## Debug mode

Set `CODING_AGENTS_DEBUG=1` to enable debug logging:

```bash
CODING_AGENTS_DEBUG=1 npx tsx your-script.ts
```

---

## Claude OAuth credentials

Claude can authenticate via `ANTHROPIC_API_KEY` or `CLAUDE_CODE_CREDENTIALS`. The latter uses OAuth credentials from a Claude Pro/Max subscription.

First, sign in locally by running `claude` and using the `/login` slash command:

```bash
claude
# then run: /login
```

Then retrieve your credentials:

| OS | Command |
|----|---------|
| macOS | `security find-generic-password -s "Claude Code-credentials" -w` |
| Linux | `cat ~/.claude/.credentials.json` |
| Windows | `type %USERPROFILE%\.claude\.credentials.json` |

Pass the output as `CLAUDE_CODE_CREDENTIALS`. The SDK automatically writes it to `~/.claude/.credentials.json` in the sandbox.

The SDK sets `ENABLE_CLAUDEAI_MCP_SERVERS=false` by default, so connectors on that claude.ai account (Gmail, Drive, ...) aren't loaded into the session, and the agent only gets the MCP servers you configure. Pass `ENABLE_CLAUDEAI_MCP_SERVERS: "true"` in `env` to opt back in.

It also sets `MCP_CONNECTION_NONBLOCKING=false`, so each run waits (up to `MCP_TIMEOUT`) for configured MCP servers to connect before the first model call, and `MCP_DISCOVERY_CACHE=false`, so a server's tool list is fetched fresh every run. Override either through `env`.

It also sets `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=0`, so every var you pass in `env` reaches the agent's Bash commands. Without it, runs using `CLAUDE_CODE_TOKEN_URL` would drop any var whose value looks like a credential, such as a `DATABASE_URL` with a password. Those runs start the CLI as a `local-agent`, which turns Claude Code's credential scrub on by default. Pass `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1"` to turn the scrub back on. The CLI then also needs `bubblewrap` installed in the sandbox.

### Shared hosts: token recovery instead of a static credential

Instead of `CLAUDE_CODE_CREDENTIALS`, a host running sessions for many users can set `CLAUDE_CODE_TOKEN_URL` (an HTTPS endpoint returning `{ "accessToken": "..." }`) and `CLAUDE_CODE_TOKEN_AUTH` (the endpoint's bearer capability) in the session environment. The SDK fetches an access token at startup and refreshes it automatically if a request is rejected, so there's no refresh token or `CLAUDE_CODE_CREDENTIALS` blob to manage per session. This requires Node 20.3+ (for `AbortSignal.any`/`AbortSignal.timeout`). Access tokens stay in memory; the endpoint capability is kept out of the child CLI's environment.

When the host cannot set up its credential proxy, it can return HTTP 503 with `{ "code": "SECRETS_UNAVAILABLE" }`. The SDK reports that code as the terminal error if the failure prevents Claude from starting or recovering its token.

The credential endpoint should authenticate and authorize every read, disable caching, return only a valid access token, and keep refresh tokens on the host.

---

## Codex OAuth credentials

Codex can authenticate via `OPENAI_API_KEY` or `CODEX_CREDENTIALS`. Unlike `CLAUDE_CODE_CREDENTIALS`, `CODEX_CREDENTIALS` is not something you retrieve locally and pass through as-is: it's a complete `auth.json` that the caller renders server-side and the SDK writes verbatim to `~/.codex/auth.json` in the sandbox.

Its `refresh_token` field is deliberately a placeholder. The caller is expected to inject an access token with days of validity plus a fresh `last_refresh`, so the CLI never has reason to refresh — token rotation stays entirely on the caller's side, and no sandbox can ever mint a new refresh token that rotates (and could invalidate) the user's real grant.

---

## Development

Build, test, and iterate locally. Start by installing dependencies and running the unit test suite:

```bash
npm install
npm run build
npm test
```

For integration and end-to-end testing, see [TESTING.md](./TESTING.md).

For testing scenarios, you can use the deterministic Eliza agent, which requires no provider API key.

---

## Resources

**Sandbox** — [Daytona Docs](https://www.daytona.io/docs/) · [Daytona GitHub](https://github.com/daytonaio/daytona)

**Agents** — [Claude Code](https://docs.anthropic.com/en/docs/claude-code) · [Codex CLI](https://developers.openai.com/codex/cli) · [Command Code](https://commandcode.ai/docs) · [GitHub Copilot](https://docs.github.com/en/copilot) · [Droid](https://docs.factory.ai/cli/) · [Gemini CLI](https://geminicli.com/docs/) · [Goose](https://block.github.io/goose/docs/) · [Kilo](https://kilo.codes/docs/) · [Kimi](https://code.kimi.com/) · [OpenCode](https://opencode.ai/docs/) · [Pi](https://github.com/badlogic/pi-mono/tree/main/packages/coding-agent)

---

## License

MIT
