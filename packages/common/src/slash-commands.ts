/**
 * Slash command definitions for git actions
 * Shared between web and simple-chat packages
 */

export interface SlashCommand {
  /** Command name without the leading slash */
  name: string
  /** Display label for the command */
  label: string
  /** Human-readable description */
  description: string
  /** Icon name (lucide-react icon) */
  icon: string
}

/**
 * Available slash commands for git operations
 */
export const SLASH_COMMANDS: SlashCommand[] = [
  {
    name: "merge",
    label: "Merge",
    description: "Merge this branch into another",
    icon: "GitMerge",
  },
  {
    name: "rebase",
    label: "Rebase",
    description: "Rebase this branch onto another",
    icon: "GitBranch",
  },
  {
    name: "pr",
    label: "Pull Request",
    description: "Create a pull request",
    icon: "GitPullRequest",
  },
  {
    name: "squash",
    label: "Squash",
    description: "Squash commits into one",
    icon: "GitCommitVertical",
  },
  {
    name: "branch",
    label: "Branch",
    description: "Create a new chat from here",
    icon: "GitBranchPlus",
  },
]

/**
 * Abort command - only shown during conflict
 */
export const ABORT_COMMAND: SlashCommand = {
  name: "abort",
  label: "Abort",
  description: "Abort the current merge or rebase",
  icon: "XCircle",
}

/**
 * Create-repository command - shown as the sole entry when a chat has no
 * linked repo (git commands don't apply yet).
 */
export const CREATE_REPO_COMMAND: SlashCommand = {
  name: "repo",
  label: "Repository",
  description: "Create repository",
  icon: "FolderGit2",
}

/**
 * Filter a single-command menu (e.g. the create-repo entry) by user input.
 * Returns the command when the typed prefix matches its name, else nothing.
 * @param input - The current input (with or without leading slash)
 * @param cmd - The single command to match against
 */
export function filterSingleCommand(
  input: string,
  cmd: SlashCommand
): SlashCommand[] {
  const filter = input.startsWith("/") ? input.slice(1).toLowerCase() : input.toLowerCase()
  if (!filter) return [cmd]
  return cmd.name.toLowerCase().startsWith(filter) ? [cmd] : []
}

/**
 * Simple fuzzy match for filtering commands
 * Returns true if all characters in the filter appear in order in the target
 */
function fuzzyMatch(filter: string, target: string): boolean {
  const filterLower = filter.toLowerCase()
  const targetLower = target.toLowerCase()

  let filterIndex = 0
  for (let i = 0; i < targetLower.length && filterIndex < filterLower.length; i++) {
    if (targetLower[i] === filterLower[filterIndex]) {
      filterIndex++
    }
  }

  return filterIndex === filterLower.length
}

/**
 * Commands to hide during an active conflict
 */
const CONFLICT_BLOCKED_COMMANDS = ["merge", "rebase", "pr"]

/**
 * Commands that act on a repo + branch to act against — they don't need a
 * sandbox/working branch to already exist (invoking one on a chat that
 * hasn't sent a message yet lazily provisions the sandbox first).
 */
const BRANCH_REQUIRED_COMMANDS = ["merge", "rebase", "pr"]

/**
 * Squash needs actual commits already sitting on the working branch (it's a
 * no-op otherwise) — unlike merge/rebase/pr it can't be meaningfully offered
 * before the chat has a real working branch with history on it.
 */
const WORKING_BRANCH_REQUIRED_COMMANDS = ["squash"]

/**
 * Filter slash commands based on user input and conflict state
 * @param input - The current input (with or without leading slash)
 * @param inConflict - Whether we're currently in a merge/rebase conflict
 * @param options.hasBranch - Whether the chat has a repo + branch selected
 *   yet. Gates merge/rebase/pr.
 * @param options.hasWorkingBranch - Whether the chat has an actual working
 *   branch (sandbox already created). Gates squash, which needs existing
 *   commits to act on. Defaults to `hasBranch` when omitted.
 * @returns Filtered list of matching commands
 */
export function filterSlashCommandsWithConflict(
  input: string,
  inConflict: boolean,
  { hasBranch = true, hasWorkingBranch = hasBranch }: { hasBranch?: boolean; hasWorkingBranch?: boolean } = {}
): SlashCommand[] {
  // Remove leading slash if present
  const filter = input.startsWith("/") ? input.slice(1) : input

  // Build command list based on conflict state
  let commands: SlashCommand[]
  if (inConflict) {
    // During conflict: show abort, hide merge/rebase/pr
    commands = [
      ABORT_COMMAND,
      ...SLASH_COMMANDS.filter((cmd) => !CONFLICT_BLOCKED_COMMANDS.includes(cmd.name)),
    ]
  } else {
    // Normal state: show all except abort
    commands = SLASH_COMMANDS
  }
  if (!hasBranch) {
    commands = commands.filter((cmd) => !BRANCH_REQUIRED_COMMANDS.includes(cmd.name))
  }
  if (!hasWorkingBranch) {
    commands = commands.filter((cmd) => !WORKING_BRANCH_REQUIRED_COMMANDS.includes(cmd.name))
  }

  if (!filter) {
    return commands
  }

  return commands.filter((cmd) => fuzzyMatch(filter, cmd.name))
}
