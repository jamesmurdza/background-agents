import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from "node:fs/promises"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Sandbox } from "@daytonaio/sdk"
import { cleanSandboxCaches } from "./sandbox-cleanup"
import { readSandboxStorage } from "./sandbox-storage"

vi.mock("./sandbox-storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./sandbox-storage")>()
  return {
    ...actual,
    readSandboxStorage: vi.fn(async () => ({
      filesystems: ["/home/daytona", "/tmp"].map((path) => ({
        path, totalBytes: 5 * 1024 ** 3, availableBytes: 200 * 1024 ** 2, totalInodes: 20000, availableInodes: 10000,
      })),
    })),
  }
})

const execute = promisify(execFile)
let fixture: string
beforeEach(async () => { fixture = await mkdtemp(path.join(process.cwd(), ".cleanup-fixture-")) })
afterEach(async () => { await rm(fixture, { recursive: true, force: true }) })

async function file(name: string) {
  const target = path.join(fixture, name)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, "keep")
  return target
}
function sandbox() {
  return {
    process: { executeCommand: async (command: string) => {
      // Exercise the real Node cleanup script against disposable test files.
      const result = await execute("bash", ["-c", command.replaceAll("/home/daytona", fixture)])
      // Restore logical paths in the script report for the server allowlist.
      return { exitCode: 0, result: "node startup warning\n" + result.stdout.replaceAll(fixture, "/home/daytona") + "\ntrailing warning" }
    } },
  } as unknown as Sandbox
}

describe("explicit sandbox cache cleanup", () => {
  it("reports insufficient capacity after cleanup instead of starting another agent", async () => {
    const capacity = {
      filesystems: ["/home/daytona", "/tmp"].map((path) => ({
        path, totalBytes: 5 * 1024 ** 3, availableBytes: 2 * 1024 ** 2, totalInodes: 2000, availableInodes: 1000,
      })),
    }
    vi.mocked(readSandboxStorage).mockResolvedValueOnce(capacity).mockResolvedValueOnce(capacity)
    const result = await cleanSandboxCaches(sandbox())
    expect(result.readyToRetry).toBe(false)
    expect(result.after).toEqual(capacity)
  })

  it("removes only disposable caches while preserving work, dependencies, credentials, and sessions", async () => {
    const caches = [".npm/_cacache/pkg", ".cache/pip/wheel", "project/.next/cache/pack", "project/node_modules/.cache/build"]
    const retained = ["project/src/app.ts", "project/.git/HEAD", "project/.next/server/app.js",
      "project/node_modules/pkg/index.js", ".npmrc", ".codex/auth.json", "tmp/codeagent-session/meta.json"]
    for (const name of [...caches, ...retained]) await file(name)
    const result = await cleanSandboxCaches(sandbox())
    expect(result.removedCaches).toHaveLength(4)
    expect(result.readyToRetry).toBe(true)
    for (const name of caches) await expect(readFile(path.join(fixture, name))).rejects.toThrow()
    for (const name of retained) expect(await readFile(path.join(fixture, name), "utf8")).toBe("keep")
  })
  it("skips a cache whose ancestor is a symlink", async () => {
    const protectedFile = await file("valuable/cache/work")
    await mkdir(path.join(fixture, "project"), { recursive: true })
    await symlink(path.join(fixture, "valuable"), path.join(fixture, "project/.next"))
    const result = await cleanSandboxCaches(sandbox())
    expect(result.skippedCaches).toContain("/home/daytona/project/.next/cache")
    expect(await readFile(protectedFile, "utf8")).toBe("keep")
  })
  it("is safe to repeat when caches are already absent", async () => {
    await file("project/README.md")
    expect((await cleanSandboxCaches(sandbox())).removedCaches).toEqual([])
    expect((await cleanSandboxCaches(sandbox())).removedCaches).toEqual([])
    expect(await readFile(path.join(fixture, "project/README.md"), "utf8")).toBe("keep")
  })
})
