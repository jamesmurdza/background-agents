"use client"

/**
 * GitHubSettingsDialog — per-connection GitHub scoping: which repos, and
 * whether this connection may write to issues/PRs.
 *
 * Unlike Gmail/Drive there's no per-tool checklist here: the GitHub App's own
 * installation permissions are fixed to read-only on code/checks/commit
 * statuses/admin and read+write on issues/PRs, so the only real choices left
 * are which repos and whether to use the write half of that grant. Both are
 * enforced by GitHub itself — the installation token is minted narrowed to
 * this policy (see GitHubMcpProvider.getToken), not checked by a proxy of
 * ours, so there's nothing finer to offer here without it being cosmetic.
 */

import { useEffect, useMemo, useState } from "react"
import * as Dialog from "@radix-ui/react-dialog"
import { AlertCircle, Github } from "lucide-react"
import {
  GITHUB_POLICY_PRESETS,
  type GitHubToolPolicy,
} from "@background-agents/mcp/github/policy"
import { DialogFooter } from "@/components/ui/dialog-parts"
import { Input } from "@/components/ui/input"
import { ModalHeader, focusChatPrompt } from "@/components/ui/modal-header"
import { useDragToClose } from "@/lib/hooks/useDragToClose"
import { cn, MODAL_OVERLAY_CLASS } from "@/lib/utils"
import {
  AccountUnlinkSection,
  SectionHeading,
  ToolSwitchRow,
} from "./McpToolPolicyParts"

interface GitHubSettingsDialogProps {
  open: boolean
  onClose: () => void
  /** Staged or saved policy, or null when GitHub isn't selected. */
  policy: GitHubToolPolicy | null
  /** Persists the policy; rejects with a user-facing message on failure. */
  onSave: (policy: GitHubToolPolicy) => Promise<void>
  /** Shown when the GitHub App is installed; asks to uninstall it everywhere. */
  onDisconnectAccount?: () => void
  /** "chat" or "scheduled job", for copy. */
  entityLabel: string
  isMobile?: boolean
}

export function GitHubSettingsDialog({
  open,
  onClose,
  policy,
  onSave,
  onDisconnectAccount,
  entityLabel,
  isMobile = false,
}: GitHubSettingsDialogProps) {
  const [allowWrite, setAllowWrite] = useState(false)
  const [selectedRepos, setSelectedRepos] = useState<string[]>([])
  const [allRepos, setAllRepos] = useState<string[] | null>(null)
  const [reposError, setReposError] = useState<string | null>(null)
  const [search, setSearch] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const { handlers: dragHandlers, dragY, isDragging } = useDragToClose({
    onClose,
    enabled: isMobile,
  })

  // Reset the draft from the saved policy each time the dialog opens.
  useEffect(() => {
    if (!open) return
    setAllowWrite(policy?.allowWrite ?? false)
    setSelectedRepos(policy?.allowedRepos ?? [])
    setSearch("")
    setError(null)
    setSaving(false)
  }, [open, policy])

  // Fetch the installation's repos once, each time the dialog opens, so the
  // picker always offers exactly what the App can currently see.
  useEffect(() => {
    if (!open) return
    let cancelled = false
    setAllRepos(null)
    setReposError(null)
    fetch("/api/mcp/connect/github/repos")
      .then(async (res) => {
        if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `HTTP ${res.status}`)
        return res.json() as Promise<{ repos: string[] }>
      })
      .then((data) => {
        if (!cancelled) setAllRepos(data.repos)
      })
      .catch((err) => {
        if (!cancelled) setReposError(err instanceof Error ? err.message : "Couldn't load repos")
      })
    return () => {
      cancelled = true
    }
  }, [open])

  const draft: GitHubToolPolicy | null = policy && {
    ...policy,
    allowWrite: allowWrite || undefined,
    allowedRepos: selectedRepos.length ? [...selectedRepos].sort() : undefined,
  }

  const dirty =
    !!policy &&
    !!draft &&
    (!!policy.allowWrite !== !!draft.allowWrite ||
      (policy.allowedRepos ?? []).slice().sort().join(",") !==
        (draft.allowedRepos ?? []).slice().sort().join(","))

  function toggleRepo(repo: string) {
    setSelectedRepos((prev) => (prev.includes(repo) ? prev.filter((r) => r !== repo) : [...prev, repo]))
  }

  const filteredRepos = useMemo(() => {
    const list = allRepos ?? []
    const q = search.toLowerCase().trim()
    if (!q) return list
    return list.filter((r) => r.toLowerCase().includes(q))
  }, [allRepos, search])

  async function handleSave() {
    if (!draft) return
    setSaving(true)
    setError(null)
    try {
      await onSave(draft)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save GitHub settings")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className={MODAL_OVERLAY_CLASS} />
        <Dialog.Content
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => { e.preventDefault(); focusChatPrompt() }}
          className={cn(
            "fixed z-50 bg-popover flex flex-col overflow-hidden",
            isMobile
              ? "inset-x-0 bottom-0 rounded-t-2xl max-h-[85vh]"
              : "top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-md max-h-[min(640px,85vh)] border border-border rounded-xl shadow-xl",
            !isDragging && isMobile && "transition-transform duration-300"
          )}
          style={isMobile ? { transform: `translateY(${dragY}px)` } : undefined}
        >
          <div {...dragHandlers}>
            {isMobile && (
              <div className="flex justify-center pt-3 pb-1">
                <div className="w-10 h-1 rounded-full bg-muted-foreground/30" />
              </div>
            )}
            <ModalHeader
              title={
                <>
                  <Github className="h-4 w-4" />
                  GitHub settings
                </>
              }
            />
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-5 text-sm">
            {draft ? (
              <>
                <section aria-labelledby="github-access-heading">
                  <SectionHeading id="github-access-heading">Access</SectionHeading>
                  <div className="rounded-lg border border-border divide-y divide-border">
                    <ToolSwitchRow
                      label="Write to issues and pull requests"
                      description="Comment, open PRs, edit issues. Merging is never available."
                      checked={allowWrite}
                      warn
                      onToggle={() => setAllowWrite((v) => !v)}
                    />
                  </div>
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    Code, checks, commit statuses and admin info are always read-only — the GitHub
                    App itself isn&apos;t granted write there.
                  </p>
                </section>

                <section aria-labelledby="github-repos-heading">
                  <SectionHeading id="github-repos-heading">
                    Repositories
                    {selectedRepos.length > 0 && (
                      <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium normal-case tracking-normal text-muted-foreground">
                        {selectedRepos.length} selected
                      </span>
                    )}
                  </SectionHeading>
                  {reposError ? (
                    <p className="text-xs text-destructive">{reposError}</p>
                  ) : allRepos === null ? (
                    <p className="text-xs text-muted-foreground">Loading repositories…</p>
                  ) : allRepos.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      This installation has no repositories. Manage it on GitHub to add some.
                    </p>
                  ) : (
                    <>
                      <Input
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Search repositories..."
                        autoComplete="off"
                        spellCheck={false}
                        className="mb-2"
                      />
                      <div className="rounded-lg border border-border divide-y divide-border max-h-56 overflow-y-auto">
                        {filteredRepos.length === 0 ? (
                          <p className="px-3 py-2 text-xs text-muted-foreground">No matches</p>
                        ) : (
                          filteredRepos.map((repo) => (
                            <ToolSwitchRow
                              key={repo}
                              label={repo}
                              description=""
                              checked={selectedRepos.includes(repo)}
                              onToggle={() => toggleRepo(repo)}
                            />
                          ))
                        )}
                      </div>
                      <p className="mt-1.5 text-xs text-muted-foreground">
                        Leave all unchecked to allow every repo this installation can access.
                      </p>
                    </>
                  )}
                </section>
              </>
            ) : (
              <p className="text-muted-foreground">
                GitHub isn&apos;t attached to this {entityLabel}. Select it in the MCP list to
                attach it, then come back here to choose what the agent can do.
              </p>
            )}

            {onDisconnectAccount && (
              <AccountUnlinkSection
                id="github-account-heading"
                title="GitHub App"
                description="Uninstalling removes GitHub MCP from every chat and scheduled job."
                onDisconnect={onDisconnectAccount}
              />
            )}
          </div>

          {draft && (
            <div className="border-t border-border px-4 pb-3">
              {error && (
                <div
                  role="alert"
                  className="mt-3 flex items-center gap-2 rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive"
                >
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  {error}
                </div>
              )}
              <DialogFooter
                onCancel={onClose}
                onAction={handleSave}
                actionLabel="Save"
                disabled={!dirty}
                loading={saving}
                isMobile={isMobile}
              />
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
