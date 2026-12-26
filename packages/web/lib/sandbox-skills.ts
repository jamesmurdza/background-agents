/**
 * Repo-scoped skill discovery/install wiring for a sandbox.
 *
 * Split out of lib/sandbox.ts (which focuses on sandbox lifecycle) since
 * these are thin, self-contained wrappers around
 * @background-agents/sandbox-skills.
 */

import type { Daytona } from "@daytonaio/sdk"
import { installSkills, discoverInstalledSkills } from "@background-agents/sandbox-skills/sandbox"
import { PATHS } from "@/lib/constants"
import { prisma } from "@/lib/db/prisma"

/**
 * Discover installed skills in a sandbox for a given repo path.
 *
 * Scans .agents/skills/ and parses SKILL.md frontmatter for each installed
 * skill. Returns a catalog suitable for injection into the system prompt.
 * Best-effort — returns an empty array on any error.
 */
export async function discoverSkillsForRepo(
  sandbox: Awaited<ReturnType<Daytona["get"]>>,
  repoPath: string
): Promise<{ name: string; description: string; location: string }[]> {
  try {
    const skills = await discoverInstalledSkills(sandbox, repoPath)
    if (skills.length > 0) {
      console.log(`[sandbox] Discovered ${skills.length} skill(s) in ${repoPath}`)
    }
    return skills
  } catch (err) {
    console.error("[sandbox] discoverSkillsForRepo failed:", err)
    return []
  }
}

/**
 * Install all repo-scoped skills into a sandbox.
 *
 * Called during sandbox creation/restoration to ensure skills are present
 * before the agent starts. Pre-validates each skill via --list to avoid
 * installing stale/renamed skills. Best-effort — individual failures are
 * logged but don't abort the overall sandbox setup.
 */
export async function installSkillsForRepo(
  sandbox: Awaited<ReturnType<Daytona["get"]>>,
  userId: string,
  repo: string
): Promise<{ installed: number; total: number }> {

  const skills = await prisma.skill.findMany({
    where: { userId, repo },
    orderBy: { createdAt: "asc" },
  })

  if (skills.length === 0) return { installed: 0, total: 0 }

  const repoPath = `${PATHS.SANDBOX_HOME}/project`

  const result = await installSkills(
    sandbox,
    repoPath,
    skills.map((s) => ({ id: s.id, fullHandle: s.fullHandle, archive: s.archive })),
    async (id) => {
      console.warn(`[sandbox] Removing stale skill DB record (confirmed not found): ${id}`)
      await prisma.skill.delete({ where: { id } }).catch(() => {})
    }
  )

  const failed = result.batchResults.filter((r) => r.status === "failed")
  if (failed.length > 0) {
    console.warn(
      `[sandbox] ${failed.length} skill install(s) failed transiently for ${repo} (DB records kept, will retry on next sandbox creation):`,
      failed.map((r) => `${r.fullHandle}: ${r.error ?? "unknown error"}`).join("; ")
    )
  }

  if (result.installed > 0) {
    console.log(
      `[sandbox] Installed ${result.installed}/${result.total} skills for ${repo}`
    )
  }

  return { installed: result.installed, total: result.total }
}
