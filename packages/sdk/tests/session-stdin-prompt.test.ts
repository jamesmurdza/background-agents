/**
 * Long prompts (e.g. replayed history) must not travel as a command-line
 * argument: Linux rejects any single argument over 128 KiB (E2BIG).
 * See https://github.com/jamesmurdza/background-agents/issues/690.
 */
import { describe, expect, it } from "vitest"
import { spawn } from "node:child_process"
import { createServer } from "node:http"
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type { JobHandle, SandboxJobs, StartJobOptions } from "@background-agents/sandbox-jobs"
import { claudeAgent, codexAgent, droidAgent, geminiAgent, kimiAgent, piAgent } from "../src/agents/index.js"
import { CLAUDE_OAUTH_RUNNER_SOURCE } from "../src/agents/claude/oauth-runner"
import { createBackgroundSession } from "../src/background/session"
import type { HistoryMessage } from "../src/background/types"
import type { AgentDefinition } from "../src/core/agent"
import type { CodeAgentSandbox } from "../src/types/provider"
import { CLAUDE_CODE_VERSION } from "../src/utils/install"
import { quote } from "../src/utils/shell"

const directory = "/tmp/codeagent-stdin-prompt"
/** Linux MAX_ARG_STRLEN. */
const ARG_LIMIT = 128 * 1024

/** ~300 KiB of history: well over the single-argument limit. */
const LONG_HISTORY: HistoryMessage[] = Array.from({ length: 300 }, (_, i) => ({
  role: i % 2 === 0 ? "user" : "assistant",
  content: `message ${i}: ${"it's a long line of history. ".repeat(35)}`,
}))

function fixture(supportsStdin: boolean) {
  const starts: StartJobOptions[] = []
  const jobs: SandboxJobs = {
    ...(supportsStdin ? { supportsStdin: true } : {}),
    async start(options) {
      starts.push(options)
      const id = options.jobId!
      return { jobId: id, pgid: 100, dir: `${directory}/${id}`, outputFile: `${directory}/${id}/output.log`,
        exitFile: `${directory}/${id}/exit`, cgroup: `/test/${id}` } satisfies JobHandle
    },
    async attach() { return null },
    async status() { return { state: "running", alive: true, exitCode: null } },
    async read(handle) { return { raw: "", cursor: 0, bytesFetched: 0, status: await jobs.status(handle) } },
    async cancel() {},
    async abort() {},
    async isAborted() { return false },
  }
  let meta = ""
  const sandbox = {
    jobs,
    async executeCommand(command: string) {
      if (command.startsWith("cat ")) return { exitCode: meta ? 0 : 44, output: meta }
      const encoded = [...command.matchAll(/printf %s '([^']+)'/g)].at(-1)?.[1]
      if (encoded) meta = Buffer.from(encoded, "base64").toString("utf8")
      return { exitCode: 0, output: "" }
    },
  } as CodeAgentSandbox
  return { sandbox, starts }
}

describe("prompt delivery via stdin", () => {
  it("sends a long Claude prompt on stdin and keeps it out of the command", async () => {
    const test = fixture(true)
    await createBackgroundSession(claudeAgent, test.sandbox, directory)
      .start("/magic do the thing", { history: LONG_HISTORY })
    const [launch] = test.starts
    expect(launch.stdin).toContain("## Conversation History")
    expect(launch.stdin).toContain("message 0:")
    expect(launch.stdin).toContain("message 299:")
    expect(launch.stdin?.endsWith("\n\n/magic do the thing")).toBe(true)
    expect(Buffer.byteLength(launch.stdin!)).toBeGreaterThan(ARG_LIMIT)
    expect(launch.command).not.toContain("message 0:")
    expect(launch.command.length).toBeLessThan(4096)
  })

  it("keeps a /skill prompt at the start of stdin so Claude expands it", async () => {
    const test = fixture(true)
    await createBackgroundSession(claudeAgent, test.sandbox, directory).start("/magic extra args")
    const [launch] = test.starts
    expect(launch.stdin).toBe("/magic extra args")
    // `claude -p … -` or a trailing `--` would put text before the slash.
    expect(launch.command).not.toMatch(/ '-'$| '--'$/)
  })

  it("sends a Codex prompt on stdin with the `-` prompt argument, also when resuming", async () => {
    const test = fixture(true)
    await createBackgroundSession(codexAgent, test.sandbox, directory, { sessionId: "thread-1" })
      .start("continue", { history: LONG_HISTORY })
    const [launch] = test.starts
    expect(launch.stdin?.endsWith("\n\ncontinue")).toBe(true)
    expect(launch.command).toMatch(/'resume' 'thread-1' '--' '-'$/)
  })

  it("falls back to the argument when the job runner can't pass stdin", async () => {
    const test = fixture(false)
    await createBackgroundSession(claudeAgent, test.sandbox, directory).start("hello")
    const [launch] = test.starts
    expect(launch.stdin).toBeUndefined()
    expect(launch.command).toMatch(/'--' 'hello'$/)
  })

  it("drops the oldest history when the prompt must stay in the command line", async () => {
    const test = fixture(false)
    const argOnlyAgent: AgentDefinition = {
      name: "arg-only", toolMappings: {}, parse: () => null,
      buildCommand: (options) => ({ cmd: "agent", args: ["--prompt", options.prompt ?? ""] }),
    }
    await createBackgroundSession(argOnlyAgent, test.sandbox, directory)
      .start("latest request", { history: LONG_HISTORY })
    const [launch] = test.starts
    expect(launch.stdin).toBeUndefined()
    expect(launch.command).toMatch(/earlier messages omitted/)
    expect(launch.command).not.toContain("message 0:")
    expect(launch.command).toContain("message 299:")
    expect(launch.command).toContain("latest request")
    // The job launcher nests the command, quoted, inside two more `sh -c` arguments.
    expect(Buffer.byteLength(quote(quote(launch.command)))).toBeLessThan(ARG_LIMIT)
  })

  it("leaves short history in the command line untouched", async () => {
    const test = fixture(false)
    const argOnlyAgent: AgentDefinition = {
      name: "arg-only", toolMappings: {}, parse: () => null,
      buildCommand: (options) => ({ cmd: "agent", args: ["--prompt", options.prompt ?? ""] }),
    }
    await createBackgroundSession(argOnlyAgent, test.sandbox, directory)
      .start("latest", { history: LONG_HISTORY.slice(0, 2) })
    expect(test.starts[0].command).not.toContain("omitted")
    expect(test.starts[0].command).toContain("message 0:")
  })
})

describe("buildCommand with promptFromStdin", () => {
  it("Claude passes no prompt argument, sentinel, or dash", () => {
    const { args } = claudeAgent.buildCommand({ promptFromStdin: true, sessionId: "s1" })
    expect(args).toContain("-p")
    expect(args).not.toContain("--")
    expect(args).not.toContain("-")
    expect(args.at(-2)).toBe("--resume")
  })

  it("Codex reads the prompt from stdin via `-`", () => {
    expect(codexAgent.buildCommand({ promptFromStdin: true }).args.slice(-2)).toEqual(["--", "-"])
  })

  // Verified live (Gemini CLI 0.74.1, Pi 0.73.1, Droid 1.38.0): stdin carries the
  // exact prompt, including on resume/fork, and `/command` prompts behave as
  // they do from the argument.
  it("Gemini keeps headless mode with an empty -p, which is appended to stdin", () => {
    const { args } = geminiAgent.buildCommand({ promptFromStdin: true, sessionId: "s1" })
    expect(args.slice(-2)).toEqual(["-p", ""])
    expect(args).toContain("--resume")
  })

  it("Pi passes -p with no message", () => {
    const { args } = piAgent.buildCommand({ promptFromStdin: true, sessionId: "s1" })
    expect(args.at(-1)).toBe("-p")
    expect(args).toContain("--session")
  })

  it("Droid passes no positional prompt, also when forking", () => {
    const script = droidAgent.buildCommand({ promptFromStdin: true, sessionId: "s1", model: "gemini-3.5-flash-lite" }).args[1]
    expect(script.split("\n").at(-1)).toMatch(/'--fork' 's1'$/)
  })

  it("Kimi stays on the argument: its CLI has no stdin prompt input", () => {
    // `kimi -p -` sends a literal "-" and `kimi -p ""` is rejected (Kimi Code 2.10.1).
    expect(kimiAgent.capabilities.supportsStdinPrompt).toBeFalsy()
    for (const agent of [geminiAgent, piAgent, droidAgent]) expect(agent.capabilities?.supportsStdinPrompt).toBe(true)
  })
})

describe("Claude OAuth runner", () => {
  it("forwards a prompt read from stdin to Claude when no `--` is given", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "claude-runner-stdin-"))
    const server = createServer((_request, response) => {
      response.writeHead(200, { "Content-Type": "application/json" })
      response.end(JSON.stringify({ accessToken: "sk-ant-oat01-synthetic-test" }))
    })
    try {
      const runner = path.join(dir, "runner.mjs")
      const fakeClaude = path.join(dir, "claude")
      await writeFile(runner, CLAUDE_OAUTH_RUNNER_SOURCE)
      // Echoes the user message it receives over stream-json as the result.
      await writeFile(fakeClaude, `#!/usr/bin/env node
if (process.argv[2] === "--version") { console.log("${CLAUDE_CODE_VERSION} (Claude Code)"); process.exit(0) }
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line)
  if (message.type === "user") console.log(JSON.stringify({ type: "result", subtype: "success", result: message.message.content }))
})
`)
      await chmod(fakeClaude, 0o755)
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
      const port = (server.address() as { port: number }).port

      const prompt = `/magic ${"x".repeat(200 * 1024)}`
      const child = spawn("node", [runner, "-p", "--output-format", "stream-json"], {
        env: { ...process.env, CLAUDE_CODE_EXECUTABLE: fakeClaude,
          CLAUDE_CODE_TOKEN_URL: `http://127.0.0.1:${port}/token`, CLAUDE_CODE_TOKEN_AUTH: "synthetic" },
      })
      let output = ""
      child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString() })
      child.stdin.end(prompt)
      const code = await new Promise<number | null>((resolve) => child.on("close", resolve))
      expect(code).toBe(0)
      const result = JSON.parse(output.trim().split("\n").at(-1)!) as { result: string }
      expect(result.result).toBe(prompt)
    } finally {
      server.close()
      await rm(dir, { recursive: true, force: true })
    }
  }, 30_000)
})
