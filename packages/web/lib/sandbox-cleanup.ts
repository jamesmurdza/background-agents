import type { Sandbox } from "@daytonaio/sdk"
import { hasAgentStorageCapacity, readSandboxStorage } from "./sandbox-storage"

// Only disposable caches: never /tmp, agent sessions, logs, credentials,
// installed dependencies, source files, or whole build directories.
const CACHE_PATHS = [
  "/home/daytona/.npm/_cacache",
  "/home/daytona/.cache/pip",
  "/home/daytona/project/.next/cache",
  "/home/daytona/project/node_modules/.cache",
] as const

const CLEANUP_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
const removedCaches = [], skippedCaches = [], failedCaches = [];
for (const target of ${JSON.stringify(CACHE_PATHS)}) {
  try {
    let current = target;
    let linked = false;
    while (current !== "/") {
      try {
        if (fs.lstatSync(current).isSymbolicLink()) { linked = true; break; }
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      current = path.dirname(current);
    }
    if (linked) { skippedCaches.push(target); continue; }
    if (!fs.existsSync(target)) continue;
    fs.rmSync(target, { recursive: true, force: true });
    removedCaches.push(target);
  } catch {
    // Cache removals are independent; return failures for the server to log.
    failedCaches.push(target);
  }
}
process.stdout.write("\\nSB-CLEANUP-RESULT:" + JSON.stringify({ removedCaches, skippedCaches, failedCaches }) + "\\n");
`

function parseCacheList(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((item: unknown) =>
    typeof item === "string" && CACHE_PATHS.some((path) => path === item))) {
    throw new Error("Could not confirm which sandbox caches were removed")
  }
  return value as string[]
}

/** Explicit user action. Caller must reserve the idle chat before invoking. */
export async function cleanSandboxCaches(sandbox: Sandbox) {
  const before = await readSandboxStorage(sandbox)
  // Encode a fixed script as a shell literal. No caller-supplied paths or code.
  const script = CLEANUP_SCRIPT.replace(/'/g, "'\\''")
  const result = await sandbox.process.executeCommand(`node -e '${script}'`, undefined, undefined, 30)
  if (result.exitCode !== 0) throw new Error("Could not free sandbox disk space. Try again or ask an admin to increase storage.")
  let parsed: unknown
  try {
    const records = result.result.split("\n").filter((line) => line.startsWith("SB-CLEANUP-RESULT:"))
    if (records.length !== 1) throw new Error("Ambiguous cleanup result")
    parsed = JSON.parse(records[0].slice("SB-CLEANUP-RESULT:".length))
  } catch {
    // Do not expose unexpected sandbox output through a JSON parser error.
    throw new Error("Could not confirm sandbox cleanup")
  }
  if (!parsed || typeof parsed !== "object") throw new Error("Could not confirm sandbox cleanup")
  const data = parsed as Record<string, unknown>
  const removedCaches = parseCacheList(data.removedCaches)
  const skippedCaches = parseCacheList(data.skippedCaches)
  const failedCaches = parseCacheList(data.failedCaches)
  if (failedCaches.length > 0) {
    // Other caches may have freed enough space; report partial failure and
    // keep the verified capacity result rather than hiding successful work.
    console.warn(`[sandbox-cleanup] Could not remove caches in sandbox ${sandbox.id}:`, failedCaches)
  }
  const after = await readSandboxStorage(sandbox)
  return { before, after, removedCaches, skippedCaches, failedCaches, readyToRetry: hasAgentStorageCapacity(after) }
}
