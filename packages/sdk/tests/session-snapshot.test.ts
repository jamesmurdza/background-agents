import { describe, expect, it, vi } from "vitest"
import { getSession } from "../src/session"
import { createBackgroundSession } from "../src/background/session"
import type { AgentDefinition } from "../src/core/agent"
import type { CodeAgentSandbox } from "../src/types/provider"
import type { JobHandle, SandboxJobs } from "@background-agents/sandbox-jobs"

describe("background snapshots", () => {
  it("resumes from the prior log when no observer persisted the native identity", async () => {
    const buildCommand = vi.fn(() => ({ cmd: "true", args: [] }))
    const agent = {
      name: "test", toolMappings: {}, buildCommand,
      parse: () => ({ type: "session" as const, id: "native-from-log" }),
    } satisfies AgentDefinition
    const prior = { currentTurn: 0, provider: "test", jobId: "old", sessionId: null }
    const sandbox = {
      executeCommand: async (command: string) => ({
        exitCode: 0, output: command.startsWith("cat ") ? JSON.stringify(prior) : "",
      }),
      jobs: {
        attach: async () => ({ jobId: "old" }),
        read: async () => ({ raw: "session\n", cursor: 8, status: { state: "exited", alive: false, exitCode: 0 } }),
        status: async () => ({ alive: false }),
        start: async (options: { jobId: string }) => ({ jobId: options.jobId, pgid: 1 }),
      },
    } as unknown as CodeAgentSandbox
    await createBackgroundSession(agent, sandbox, "/tmp/codeagent-resume").start("next")
    expect(buildCommand).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "native-from-log" }))
  })

  it.each(["claude", "codex", "kimi"])("reattaches to %s without installation or credential writes", async (provider) => {
    const ensureProvider = vi.fn(async () => { throw new Error("Disk is read-only") })
    const executeCommand = vi.fn(async (command: string) => {
      if (command.startsWith("cat ")) return {
        exitCode: 0, output: JSON.stringify({ provider, currentTurn: 0, sessionId: null }),
      }
      throw new Error("Disk is read-only")
    })
    const sandbox = { ensureProvider, executeCommand, setEnvVars: vi.fn() } as CodeAgentSandbox
    const session = await getSession(`readonly-${provider}`, { sandbox })
    expect(ensureProvider).not.toHaveBeenCalled()
    await expect(session.start("next")).rejects.toThrow("Disk is read-only")
    expect(ensureProvider).toHaveBeenCalledOnce()
  })

  it("reads session identity and output without writing metadata", async () => {
    const executeCommand = vi.fn(async (command: string) => {
      if (command.startsWith("cat ")) return {
        exitCode: 0, output: JSON.stringify({ jobId: "job", provider: "test", currentTurn: 0 }),
      }
      throw new Error("Disk is read-only")
    })
    const jobs = {
      attach: async () => ({ jobId: "job" }) as JobHandle,
      read: async () => ({ raw: "session\n", cursor: 8, status: { state: "running", alive: true, exitCode: null } }),
    } as unknown as SandboxJobs
    const sandbox = { jobs, executeCommand } as unknown as CodeAgentSandbox
    const agent = {
      name: "test", toolMappings: {}, buildCommand: () => ({ cmd: "true", args: [] }),
      parse: () => [{ type: "session", id: "native-session" }, { type: "token", text: "hello" }],
    } satisfies AgentDefinition

    for (let read = 0; read < 2; read++) {
      // A cold observer must derive the identity again from the output log.
      const snapshot = await createBackgroundSession(agent, sandbox, "/tmp/codeagent-test").getSnapshot()
      expect(snapshot.sessionId).toBe("native-session")
      expect(snapshot.events).toContainEqual({ type: "token", text: "hello" })
    }
    expect(executeCommand.mock.calls.every(([command]) => command.startsWith("cat "))).toBe(true)
  })
})
