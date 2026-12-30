# Daytona Background Agents Web App

A Next.js chat application for interacting with AI coding agents in isolated Daytona sandboxes. Each chat session is tied to a Git branch, enabling safe code experimentation and collaboration.

https://github.com/user-attachments/assets/d3a10c97-8a23-4171-a08f-c08179b419d6

## Features

- **Multi-Agent Support**: choose from any agent supported by the [`@background-agents/sdk`](../sdk) SDK
- **Sandbox Isolation**: each chat session runs in an isolated Daytona sandbox environment
- **Git Integration**: conversations are tied to Git branches, with optional GitHub repository integration
- **Model Selection**: choose different models for each agent based on your API keys
- **Scheduled & Triggered Jobs**: run agents automatically on a recurring interval or via a generic incoming webhook (a token URL any external system — GitHub, Slack, Zapier, etc. — can POST to), with optional auto-PR creation. Managed from the `/jobs` page.
- **MCP Servers**: attach Model Context Protocol servers to chats and scheduled jobs: GitHub, Gmail, Google Drive, Google Contacts, and vendors' own hosted servers (Linear, Notion, Sentry, ...)
- **Skills**: install repo-scoped agent skills from the [skills.sh](https://skills.sh) marketplace
- **Dark/Light Theme**: system-aware theming with manual override options

Git dialogs belong to the chat that opened them and close when you switch chats.
Delayed dialog callbacks and branch-list responses from a previous chat selection
are ignored, so a pending command cannot retarget another chat.
Pending git actions stay associated with their chat until completion, even when
you switch away and return. Additional git actions in that chat are blocked while
one is pending; actions in other chats can proceed independently.
Completion only closes the dialog that submitted the action. A dialog dismissed
and reopened while the action is pending stays open when that action finishes.

### GitHub star reward

Credit options open automatically when the selected paid shared model runs out
of credits while a chat is open. They also open from **Add credits** on either
credit-warning banner, when a send is blocked by an empty balance, and when
selecting a paid shared model with no credits. Dismissing the automatic prompt
keeps it closed until the balance recovers and is depleted again; explicit
actions can always reopen it. Blocked sends preserve the draft and attachments.
Free models and personal API keys remain usable without credits.

The dialog checks whether the signed-in GitHub account has starred
`jamesmurdza/background-agents`. Its star button stars the repository through the
GitHub API and immediately grants $1.00 in credits. An account can receive this
reward only once, including when an admin has already granted its star reward.
Unstarring later does not remove credits or make the reward available again.
The star reward button stays disabled until the status check succeeds, while
the claim is pending, and after the reward has been claimed. A failed status
check leaves it disabled; reopening the dialog retries the check. The POST
endpoint checks the ledger before granting and uses the same unique reward
key as admin grants to prevent repeat or concurrent claims.

### Sandbox recovery

Starts from terminals, previews, files, git, cleanup, and agent sends can restart
stopped or archived sandboxes, but never recover an error state automatically.
Recovery requires **Recover existing sandbox** after the dialog explains that
a backup may be restored and recent writes may be lost. The shared start helper
defaults `allowRecover` to false; only the explicit recovery action enables it.
Passive reads never start or recover a sandbox. Start/recovery retries share a
single timeout budget; cleanup allows up to 120 seconds for startup within its
180-second request limit.

Sandbox and storage error banners offer **Check sandbox**; provider errors
and time limits do not. A missing sandbox uses the turn's retry/continue action
to recreate it instead. New send failures, saved turn failures, and stream
completion events carry structured error codes for these controls; message
matching is retained only for older saved failures without a code.
**Check again** only refreshes Daytona state;
**Recover existing sandbox** can start stopped sandboxes. For error states,
it is offered only when Daytona confirms recoverability. Ordinary sends and
Retry leave errored sandboxes intact and direct users to **Check sandbox**;
they do not authorize recovery, including when recoverability is unknown.
The recovery action starts or recovers in place and verifies capacity
without sending a prompt. If recovery succeeds but capacity is still
insufficient or cannot be verified, the dialog shows the storage explanation
with cleanup guidance instead of a generic recovery error. If Daytona reports an
unrecoverable error, the dialog recommends admin/Daytona support and existing
backups first. **Replace sandbox** requires a data-loss acknowledgement and a
fresh server-side confirmation of that state. It reserves the idle chat,
prepares a replacement with the existing memory and disk allocations, restores
its remote branch where possible, then
atomically attaches it and clears execution/session pointers. The transcript
is kept, queued work is paused, and local files/unpushed work are not copied.
If attaching the replacement or saving its transcript notice fails, the newly
created sandbox is deleted on a best-effort basis to avoid orphaned compute.
Setup failures before a handle is returned also delete the allocated sandbox.
Replacement installs the repository skills before it is attached to the chat.
If the existing resource settings cannot be read, replacement is refused rather
than silently using smaller defaults.
The original sandbox ID is recorded in the transcript and is not deleted by
replacement; its existing Daytona retention policy still applies. Transient
errors and unknown recoverability never authorize replacement.

Automatic replacement happens only after Daytona confirms that the sandbox
no longer exists (HTTP 404). Lookup, start, and recovery failures retain the
existing association rather than discarding its filesystem or session.
First-time creation and recreation share a database-backed allocation claim.
Concurrent requests wait and reread the chat to reuse the winning sandbox,
including its current native session pointer. Allocation does not hold an open
database transaction. Attachment checks claim ownership and the expected old
sandbox ID; a failed attachment deletes only a confirmed unattached allocation.
Creation claims expire after seven minutes, and queue maintenance releases dead
creators without changing the queue's pause setting or interrupting active turns.
An auxiliary start also preserves a send claim acquired while it was allocating.
Recoverable Daytona error states are recovered in place only through the
explicit recovery action. If starting a stopped sandbox puts it into an error
state, ordinary starts return recovery guidance without attempting restoration.
An explicit recovery request can recover once within its existing timeout budget.
Daytona recovery may restore a backup; the newest writes are not guaranteed.

Before an agent turn, the server checks free
blocks and inodes for both the workspace and session storage. Each filesystem
requires at least 100 MiB free. Inode availability is required only when its
total is positive; zero or unsupported totals mean there is no known fixed
inode limit. Both statistics are read in one toolbox request. A failed,
timed-out, or unreadable probe is logged and allows sending with capacity
unknown; during-turn failure detection remains the fallback. Confirmed low
capacity blocks every send, including Retry. Explicit recovery still reports
when capacity cannot be verified instead of claiming storage is ready. Terminal
access and explicit cleanup remain available when space is too low to run.

After an agent output read or turn fails, the server checks Daytona state and,
when reachable, available disk blocks and inodes. For interactive chats,
confirmed failures end the turn with a saved explanation and pause queued
prompts. Final metering is attempted before teardown, and the error notice is
saved before another turn can start. The server first tries to terminate only
the agent's verified process group and cgroup without writing disk markers.
If this cannot be confirmed, it stops the sandbox through Daytona's control plane. Its
filesystem and session pointers are retained. Free space in the terminal or
ask an admin to increase disk space using **Sandbox resources**, then retry.
Temporary network or health-check failures retain the execution for
reconnection. These checks run on failure. The proactive warning below uses a separate bounded check.

Manual **Stop** also meters usage after cancellation and final output
persistence, before releasing the turn and its secrets. Attribution uses the
stopped assistant's usage metadata and native session ID, with the saved session
as a fallback. Metering failures are logged and do not prevent Stop from finishing.
Session usage cursors prevent duplicate charges if metering runs again.
After Stop succeeds, the app refreshes the displayed credit balance.

Storage error banners include **Free disk space**. After confirmation, this
owner-only action starts the same idle sandbox and removes only
npm and pip download caches, `.next/cache`, and `node_modules/.cache`. It skips
symlinked cache paths and preserves code, installed dependencies, credentials,
agent sessions, and logs. It does not clear `/tmp` or install missing tools.
If the sandbox is in an error state, recover it explicitly before cleanup.
The dialog reports free space after cleanup and whether it is sufficient to
retry. If no eligible caches exist or space remains low, use the terminal or
ask an admin to increase **Sandbox resources**. Cleanup reserves the chat
against concurrent sends and queue dispatch without changing its queue pause
setting, including pause/resume choices made while cleanup is running. Success,
failure, and insufficient capacity only release the cleanup reservation.
Cleanup never sends another agent prompt directly; an unpaused queue may resume
through its worker, with confirmed low capacity still blocking agent sends. The
error-banner cleanup action refreshes chat/queue state after every attempt.
Maintenance clears abandoned cleanup/replacement reservations after their
workers can no longer be running. New lease IDs contain a server timestamp;
client activity updates cannot shorten or extend them. Legacy leases use the
server-managed update time.

When disk usage reaches **80%** on either monitored filesystem, the selected
chat shows an amber warning with the percentage used and free space. The
warning offers **Free disk space**, **Refresh usage**, and, for admins,
**Increase resources**. A running agent must be stopped explicitly before
cleanup or resizing; reaching the warning threshold does not interrupt it.

The authenticated, owner-only storage probe reads existing running sandboxes
without starting or recovering them. Usage is checked every 30 seconds while
the selected agent is running, with polling paused in background tabs and
while the cleanup dialog is open. Idle chats check on opening or focus rather
than polling: toolbox requests count as activity and must not prevent idle
auto-stop. **Refresh usage** checks again after manual cleanup or resizing.
A verified cleanup result updates the warning after its dialog closes. The
warning clears below 80%. Failed refreshes retain the last known high usage
with a stale-data explanation; an initial failed probe does not invent usage.
Stopped sandboxes do not change the agent's state.

## Architecture

- **Frontend**: Next.js 16 with React 19, Tailwind CSS 4, and Radix UI primitives
- **Authentication**: NextAuth.js with GitHub OAuth provider and Prisma adapter
- **Database**: PostgreSQL with Prisma ORM (local, Supabase, or Neon serverless)
- **Agent SDK**: Uses [`@background-agents/sdk`](../sdk) for agent session management
- **Sandbox**: Daytona SDK for isolated development environments
- **State Management**: Server data (chats, messages, settings) managed via TanStack Query; localStorage holds only device-local UI state (current chat, drafts, unseen markers)

## Usage

### Development

Run the web app locally against a local Postgres database. Set the following in `.env` **at the repo root** (the `npm` scripts below are root scripts that load it):

```bash
DATABASE_URL="postgresql://sandboxed:sandboxed123@localhost:5432/sandboxed_agents"
DAYTONA_API_KEY="dtn_your_key_here"
NEXTAUTH_URL="http://localhost:4000"
NEXTAUTH_SECRET="random-string-for-session-jwt"

# GitHub OAuth (standard sign-in flow; requires a real OAuth app)
GITHUB_CLIENT_ID="placeholder"
GITHUB_CLIENT_SECRET="placeholder"
```

> [!IMPORTANT]
> `ENCRYPTION_KEY` defaults to a non-secret dev key. Override with `openssl rand -hex 32` before deploying.

Run from the repo root:

```bash
npm install
npm run prisma:migrate
npm run dev
```

App is at http://localhost:4000.

### Database migration

After editing `packages/web/prisma/schema.prisma`, run from the repo root:

```bash
npm run prisma:migrate
```

This creates a new migration file in `packages/web/prisma/migrations/` (commit it) and applies it to your local DB. Run the same command after pulling to apply migrations others have added.

### Deployment

Deploy the app to Vercel. Uses a real GitHub OAuth app and requires `ENCRYPTION_KEY` for at-rest encryption of user-stored API credentials.

Env:

```bash
DATABASE_URL="postgresql://..."     # production database (may be a pooled connection)
# `POSTGRES_URL` (the Vercel Postgres integration variable) is accepted as a
# fallback if DATABASE_URL is unset.

# Migrations must run over a direct/session connection (port 5432), NOT a
# transaction pooler (port 6543). If DATABASE_URL points at a pooler (e.g.
# Supabase or Neon), set the direct connection here so `prisma migrate deploy`
# can take its advisory lock during the Vercel build. `POSTGRES_URL_NON_POOLING`
# (the Neon/Vercel integration variable) is also accepted.
DIRECT_URL="postgresql://...:5432/..."

DAYTONA_API_KEY="dtn_..."
NEXTAUTH_URL="https://your-domain.com"
NEXTAUTH_SECRET="<random-secret>"
GITHUB_CLIENT_ID="<github-oauth-app-id>"
GITHUB_CLIENT_SECRET="<github-oauth-app-secret>"

# REQUIRED in production — credential encryption refuses to run without it
ENCRYPTION_KEY="<openssl rand -hex 32>"

# Required for /api/cron/* endpoints (set in Vercel project env)
CRON_SECRET="<random-secret>"

# Optional: web push notifications (lib/server/push.ts). Off by default —
# leave unset and notifications stay toasts/browser notifications only.
# Generate a pair with: npx web-push generate-vapid-keys
NEXT_PUBLIC_VAPID_PUBLIC_KEY="<public-key>"  # also read client-side; not secret
VAPID_PUBLIC_KEY="<same public-key>"
VAPID_PRIVATE_KEY="<private-key>"            # server-only
VAPID_SUBJECT="mailto:you@example.com"
```

Phones running the Expo mobile app register an Expo push token through the same `POST /api/user/push-subscriptions` endpoint (`kind: "expo"`, the token as `endpoint`), and need no server configuration: pushes go to Expo's push service. Unlike web push, those payloads are not end-to-end encrypted and pass through Expo's servers, so phones get a generic message body with only the chat ID attached. Set `EXPO_ACCESS_TOKEN` only if the Expo project has enhanced push security enabled.

Deploys to Vercel via `packages/web/vercel.json`. The `prebuild` script (`scripts/prisma-deploy.mjs`) runs `npx prisma migrate deploy` during the Vercel build to apply migrations to the production database. It connects using the first of `DIRECT_URL`, `POSTGRES_URL_NON_POOLING`, or `DATABASE_URL` that is set, and refuses to run through a transaction pooler (port 6543) because `prisma migrate deploy` takes a session-level advisory lock that hangs behind PgBouncer.

To enable MCP servers (vendor-hosted ones like Linear and Notion, GitHub and
Gmail, Google Drive, Google Contacts), set the variables listed in the [`mcp` README](../mcp/README.md#in-backgrounder).

Use the Gmail, Google Drive, or Google Contacts settings button in the MCP picker to configure a selected server before sending the first message. Your settings are applied when the chat is created. Google Drive supports access presets, individual tools, and an allowlist of folders and their subfolders. Add one folder link or ID per line. The **Read only** preset applies to the chat or scheduled job with the current Google connection. Changing **Google account access** applies to every chat and scheduled job and opens Google consent.

Drive's **Download files** and **Upload files** switches independently control transfers between Drive and the agent's workspace. Downloads support binary files (up to 20 MB) and Google document exports; uploads create new files (up to 4 MB). Transfers use five-minute URLs, with permissions checked again when used. Upload requires a Google account linked with write access. Existing saved tool selections are preserved; choose a preset or enable the switches to add transfers.

To email users when a scheduled agent run finishes, set a [Tinysend](https://tinysend.com/developers/transactional) mailbox-scoped key. Without it, nothing is sent. Create the key on a Tinysend **Mailbox**, not a Newsletter: a newsletter's sender can't send transactional email, and Tinysend rejects it with `422 mailbox_not_found`. By default emails go from `backgrounder-notifications@tinysend.com`; set `TINYSEND_FROM` to override that:

```bash
TINYSEND_API_KEY="sk_mbx_..."
# Only needed with an account-wide sk_ key, to choose which mailbox sends.
# Unset, emails go from backgrounder-notifications@tinysend.com:
# TINYSEND_FROM="notifications@backgrounder.dev"
```

Users choose which runs send an email (only failures by default, every run, or off) in Settings → Notifications. Each job can turn its own emails off in its options. Emails go to the GitHub account's email address. They contain links to the chat and the PR, but not the agent's output. Links are built from `NEXTAUTH_URL`.

To let users connect Netlify (Settings → Integrations), create an OAuth application at [app.netlify.com/applications](https://app.netlify.com/applications) with the redirect URI `<NEXTAUTH_URL>/api/netlify/callback`, then set:

```bash
NETLIFY_OAUTH_CLIENT_ID="..."
NETLIFY_OAUTH_CLIENT_SECRET="..."
```

To offer free shared models to users without their own API key, set one or
more comma-separated keys per pool (each shared run picks one at random):

```bash
OPENCODE_API_KEY="key-1,key-2"   # OpenCode-routed shared models
GEMINI_API_KEY="key-1,key-2"     # Gemini shared models
```

Raw keys are kept out of sandboxes by default via Daytona secrets; see
`DAYTONA_USER_KEY_SECRETS` in `.env.example` for the kill switch that puts a
pool's keys back in the sandbox raw (by leaving its `OPENCODE_SHARED`/
`GEMINI_SHARED` entry out of that var's value, or setting it to `"none"`).

If Daytona cannot set up the proxy for a protected credential, the chat offers Retry and shows Report issue after repeated proxy failures. Retry resends the prompt with its attachments.
If setup fails before a queued prompt starts, the queue pauses and shows the proxy error under that prompt. Resume queue retries the same prompt in place.

To let AI-generated chat names and PR titles/descriptions use a real model
instead of their deterministic fallback strings, set:

```bash
OPENROUTER_API_KEY="..."   # optional — these features degrade gracefully without it
```

To enable Stripe credit top-ups (optional — billing is only enabled when `BILLING_ENABLED="true"` and both Stripe secrets are set; otherwise checkout and the webhook return 404, the UI hides top-ups, and the rest of the app runs normally), set:

```bash
BILLING_ENABLED="true"
STRIPE_SECRET_KEY="sk_test_..."
STRIPE_WEBHOOK_SECRET="whsec_..."   # differs per environment; webhook route is /api/stripe/webhook
STRIPE_PRICE_MAP='{"pack_5":"price_...","pack_10":"price_..."}'   # pack id -> Stripe price id
```

### Testing

End-to-end tests run against a local test database.

> [!WARNING]
> Each E2E run wipes the test database via `prisma migrate reset --force`. `DATABASE_URL` must contain `localhost` or `127.0.0.1`.

Env — copy `packages/web/.env.test.example` to `packages/web/.env.test` (overrides the dev env from `.env`):

```bash
# DATABASE_URL MUST contain "localhost" or "127.0.0.1" (safety check)
DATABASE_URL="postgresql://sandboxed:sandboxed123@localhost:5432/sandboxed_agents_test"

# Test-mode constants — Playwright and `npm run dev:test` both read these
ENABLE_TEST_AUTH=true
NEXTAUTH_SECRET=test-secret-for-e2e-tests
NEXTAUTH_URL=http://localhost:4000
GITHUB_CLIENT_ID=placeholder
GITHUB_CLIENT_SECRET=placeholder
```

`ENABLE_TEST_AUTH=true` lets Playwright skip GitHub OAuth and sign in as a test user.

Tests create real sandboxes, so `DAYTONA_API_KEY` must be available to Playwright. `playwright.config.ts` loads `packages/web/.env.test` and then falls back to root `.env.local` (not root `.env`) — either export `DAYTONA_API_KEY` in your shell (see [AGENTS.md](../../AGENTS.md)) or add it to root `.env.local`.

Run from `packages/web/`:

```bash
npm run test:e2e
```

To start a dev server using the same env profile as the end-to-end tests, run from the repo root:

```bash
npm run dev:test
```

This way, you can reproduce a failing test manually in your browser.

Unit tests (`*.test.ts` files throughout `lib/`, `app/`, and `components/`) run on [Vitest](https://vitest.dev) via `vitest.config.ts`, but this package has no `test` script or `vitest` devDependency of its own. `npx vitest run` from `packages/web/` works after `npm install` at the repo root because `vitest` is hoisted from sibling packages (`sandbox-git`, `sandbox-jobs`, `sandbox-secrets`, `sandbox-terminal`, `sdk`) — don't rely on that staying true if those packages ever drop it.
