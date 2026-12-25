# @background-agents/sandbox-git

Git operations for Daytona sandboxes via `sandbox.process.executeCommand()`.

## Why?

- **No toolbox dependency** - Works with any Daytona sandbox
- **Credentials never stored** - Passed via git `-c` flags per-operation
- **Simple API** - Just pass the token, no username needed

## Usage

```typescript
import { Daytona } from "@daytonaio/sdk"
import { createSandboxGit } from "@background-agents/sandbox-git"

const daytona = new Daytona({ apiKey })
const sandbox = await daytona.get(sandboxId)
const git = createSandboxGit(sandbox)

// Clone
await git.clone("https://github.com/owner/repo.git", path, "main", undefined, token)

// Branch operations
await git.createBranch(path, "feature/new-feature")
await git.checkoutBranch(path, "feature/new-feature")

// Status
const status = await git.status(path)
console.log(`On branch: ${status.currentBranch}`)

// Remote operations
await git.fetch(path, token)                // fetch from origin
await git.fetch(path, token, "main")        // fetch a specific refspec
await git.fetchBranch(path, "main", token)  // fetch a branch + create remote tracking ref
await git.pull(path, token)
await git.push(path, token)                 // defaults to --no-verify
await git.push(path, token, { noVerify: false })  // run pre-push hooks
```

## API

| Method | Description |
|--------|-------------|
| `clone(url, path, branch?, commitId?, token?)` | Clone a repository |
| `createBranch(path, branchName)` | Create a new branch |
| `checkoutBranch(path, branchName)` | Switch to a branch |
| `status(path)` | Get repository status |
| `fetch(path, token?, refspec?)` | Fetch from remote |
| `fetchBranch(path, branch, token?)` | Fetch a specific branch |
| `pull(path, token?)` | Pull from remote |
| `push(path, token?, options?)` | Push to remote. `options.noVerify` skips pre-push hooks (default: `true`). Resolves to a `PushResult` |

`push()` resolves to a `PushResult` (derived from `--porcelain` output): `{ output, updated, newBranch, range }`, where `updated` is `true` only when the remote ref actually advanced, `newBranch` is `true` when the push created a new remote branch, and `range` is the `"<old>..<new>"` sha range when an existing ref moved (`null` otherwise).

## Errors

Git operations throw on failure. `@background-agents/sandbox-git` exports:

| Export | Description |
|--------|-------------|
| `GitError` | Base error — `message`, `command`, `exitCode`, `output`. None of these contain the token (raw or encoded), so errors are safe to log |
| `GitAuthError` | Thrown when auth fails (invalid/expired token, no access) |
| `GitNotFoundError` | Thrown when the repository doesn't exist or isn't accessible |
| `isAuthError(output)` | Heuristic check for auth failures in raw command output |
| `isNotFoundError(output)` | Heuristic check for "repository not found" in raw command output |
| `isNonFastForwardError(output)` | Heuristic check for a rejected non-fast-forward push |
| `createGitError(command, exitCode, output)` | Builds the right `GitError` subclass from raw output |

## Other Exports

Lower-level helpers used internally (and available for advanced use):

| Export | Description |
|--------|-------------|
| `withAuth(token, gitCmd)` | Prepends the `git -c http.extraHeader=…` auth flag to a git subcommand string (see How Credentials Work below) |
| `esc(arg)` | Shell-escapes a single argument for use in a command string |
| `parseGitStatus(porcelainOutput, aheadBehindOutput)` | Parses `git status --porcelain -b` output (plus ahead/behind counts) into a `GitStatus` |
| `parseAheadBehind(output)` | Parses `git rev-list --left-right --count` output into `{ ahead, behind }` |

## How Credentials Work

Credentials are passed inline via git's `-c` flag. The token is sent as HTTP Basic
auth with a fixed username (`x-access-token`), so callers only need to supply the token:

```bash
git -c http.extraHeader='Authorization: Basic <base64>' push
# where <base64> = base64("x-access-token:<token>")
```

This means:
- No git config files are modified, and nothing is written to disk
- No cleanup needed
- The credential is applied only for that single command

**Caveat:** because the header is part of the command string (not an environment
variable), the `<base64>` value is briefly visible in the sandbox process list while
the command runs. Base64 is encoding, not encryption, so it can be trivially decoded —
treat the sandbox as a trusted environment.

**Note on `clone`:** the `-c http.extraHeader=…` flag must be placed *before* the
`clone` subcommand (as it is here). The seemingly equivalent `git clone -c <key>=<value> …`
form is actually `clone`'s own `--config` option, which **persists** the value into the
new repo's `.git/config` — a credential leak. Placing `-c` before `clone` makes it the
top-level `git` flag, which is process-scoped and never written to the new repo. This
caveat is unique to `clone` (and `submodule`); other subcommands don't accept a
persisting `-c` form.

## Tests

```bash
npm run typecheck
npm run test -w @background-agents/sandbox-git
```
