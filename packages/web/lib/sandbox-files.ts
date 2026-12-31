/**
 * File upload helpers for an existing sandbox.
 *
 * Split out of lib/sandbox.ts (which focuses on sandbox lifecycle) since
 * these are a self-contained concern used by the message send path and the
 * prompt queue.
 */

import type { Daytona } from "@daytonaio/sdk"
import { quote } from "@background-agents/sdk"

/**
 * Upload files to an existing sandbox under destDir, resolving filename
 * conflicts with -1, -2, …, -timestamp suffixes. The directory is created if
 * it doesn't exist. Returns the destination paths.
 */
export async function uploadFilesToSandbox(
  sandbox: Awaited<ReturnType<Daytona["get"]>>,
  destDir: string,
  files: File[]
): Promise<string[]> {
  await sandbox.process.executeCommand(`mkdir -p '${destDir}'`)
  const paths: string[] = []
  for (const file of files) {
    const resolvedName = await resolveFilename(sandbox, destDir, file.name)
    const destPath = `${destDir}/${resolvedName}`
    const buffer = Buffer.from(await file.arrayBuffer())
    await sandbox.fs.uploadFile(buffer, destPath)
    paths.push(destPath)
  }
  return paths
}

/** Whether every path still exists. Throws if the sandbox can't be asked. */
export async function allFilesExist(
  sandbox: Awaited<ReturnType<Daytona["get"]>>,
  paths: string[]
): Promise<boolean> {
  const result = await sandbox.process.executeCommand(paths.map((path) => `test -e ${quote(path)}`).join(" && "))
  return result.exitCode === 0
}

async function resolveFilename(
  sandbox: Awaited<ReturnType<Daytona["get"]>>,
  destDir: string,
  filename: string
): Promise<string> {
  if (!(await fileExists(sandbox, `${destDir}/${filename}`))) return filename

  const lastDot = filename.lastIndexOf(".")
  const hasExt = lastDot > 0
  const base = hasExt ? filename.slice(0, lastDot) : filename
  const ext = hasExt ? filename.slice(lastDot) : ""

  for (let counter = 1; counter < 100; counter++) {
    const candidate = `${base}-${counter}${ext}`
    if (!(await fileExists(sandbox, `${destDir}/${candidate}`))) return candidate
  }
  return `${base}-${Date.now()}${ext}`
}

async function fileExists(
  sandbox: Awaited<ReturnType<Daytona["get"]>>,
  path: string
): Promise<boolean> {
  try {
    const result = await sandbox.process.executeCommand(`test -e "${path}" && echo "exists"`)
    return result.result?.trim() === "exists"
  } catch {
    return false
  }
}
