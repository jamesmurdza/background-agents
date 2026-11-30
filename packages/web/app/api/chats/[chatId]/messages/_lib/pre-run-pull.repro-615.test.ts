/**
 * Reproduction for issue #615: first message's auto-pull fails with
 * "couldn't find remote ref refs/heads/agent/<name>".
 *
 * Runs the real runPreRunPull / autoPullBeforeRun against real git repos (a
 * local bare repo stands in for GitHub), replaying the same git steps
 * createSandboxForChat uses for a first-time sandbox: clone baseBranch, then
 * `git checkout -b <newBranch>` locally — never pushed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { execSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { SandboxLike } from "@background-agents/sandbox-git"

vi.mock("@/lib/db/git-messages", () => ({ createGitOperationMessage: vi.fn() }))

import { runPreRunPull } from "./pre-run-pull"

/** A SandboxLike that runs commands on the local machine. */
const localSandbox: SandboxLike = {
  process: {
    executeCommand: async (command: string) => {
      try {
        const result = execSync(command, { shell: "/bin/bash", encoding: "utf8", stdio: "pipe" })
        return { exitCode: 0, result }
      } catch (e) {
        const err = e as { status?: number; stdout?: string; stderr?: string }
        return { exitCode: err.status ?? 1, result: `${err.stdout ?? ""}${err.stderr ?? ""}` }
      }
    },
  },
}

let dir: string
let remote: string
let repoPath: string
const branch = "agent/vivid-storm-c5xe"
const sh = (cmd: string) => execSync(cmd, { shell: "/bin/bash", encoding: "utf8", stdio: "pipe" })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "repro-615-"))
  remote = join(dir, "origin.git")
  repoPath = join(dir, "project")
  // "GitHub": a bare repo with a main branch.
  sh(`git init -q --bare -b main ${remote}`)
  const seed = join(dir, "seed")
  sh(`git clone -q ${remote} ${seed} && cd ${seed} && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m init && git push -q origin main`)
  // createSandboxForChat (first-time): clone baseBranch, create the agent branch LOCALLY only.
  sh(`git clone -q --single-branch -b main ${remote} ${repoPath} && cd ${repoPath} && git checkout -q -b ${branch}`)
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe("issue #615", () => {
  it("first message on a sandbox pre-created by /sandbox/ensure (Terminal/VS Code/Merge) hits auto-pull on a never-pushed branch", async () => {
    const errors: unknown[] = []
    const spy = vi.spyOn(console, "error").mockImplementation((...a) => { errors.push(a) })

    // Sandbox already exists (created by /sandbox/ensure), so the message path
    // reuses it: createdSandbox === false → the pre-run pull gate opens.
    const result = await runPreRunPull({
      sandbox: localSandbox,
      repoPath,
      chat: { repo: "octocat/hello" } as never,
      chatId: "chat-1",
      branch,
      githubToken: "ghtoken",
      createdSandbox: false,
    })
    spy.mockRestore()

    // Swallowed — the turn is not blocked by it…
    expect(result).toEqual({ pullConflictNote: "" })
    // …but it logs the exact error from the issue.
    expect(errors).toHaveLength(1)
    const [prefix, err] = errors[0] as [string, { output: string; exitCode: number }]
    expect(prefix).toBe("[chats/messages] auto-pull failed:")
    expect(err.exitCode).toBe(128)
    expect(err.output).toContain(`couldn't find remote ref refs/heads/${branch}`)
    console.log("REPRODUCED:", prefix, err)
  })

  it("after the first turn's end-of-turn push creates the branch, the second message's auto-pull succeeds", async () => {
    sh(`cd ${repoPath} && git push -q origin ${branch}`)
    const spy = vi.spyOn(console, "error").mockImplementation(() => {})
    await runPreRunPull({
      sandbox: localSandbox, repoPath, chat: { repo: "octocat/hello" } as never,
      chatId: "chat-1", branch, githubToken: "ghtoken", createdSandbox: false,
    })
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
  })
})
