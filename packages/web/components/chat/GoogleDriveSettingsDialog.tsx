"use client"

/**
 * GoogleDriveSettingsDialog — per-connection Google Drive scoping (access
 * preset, individual tools, folder / shared drive / ownership limits) plus the
 * account-level link: switch it between read-only and full access at Google,
 * or unlink it. Policy changes are edited locally and saved together;
 * /api/mcp/google-drive enforces the saved policy on the agent's next call.
 */

import { useEffect, useMemo, useState } from "react"
import * as Dialog from "@radix-ui/react-dialog"
import { AlertCircle, Loader2, Lock, Unlink } from "lucide-react"
import {
  GOOGLE_DRIVE_POLICY_PRESETS,
  GOOGLE_DRIVE_READ_TOOLS,
  GOOGLE_DRIVE_TOOL_NAMES,
  type GoogleDriveToolName,
  type GoogleDriveToolPolicy,
  parseDriveFolderId,
} from "@background-agents/mcp/google-drive/policy"
import { GoogleDriveIcon } from "@/components/icons/google-drive-icon"
import { DialogFooter } from "@/components/ui/dialog-parts"
import { ModalHeader, focusChatPrompt } from "@/components/ui/modal-header"
import { Textarea } from "@/components/ui/textarea"
import { useDragToClose } from "@/lib/hooks/useDragToClose"
import { cn, MODAL_OVERLAY_CLASS } from "@/lib/utils"
import {
  AccessPresetPicker,
  Field,
  SectionHeading,
  sameTools,
  type ToolPreset,
  ToolSwitchRow,
} from "./McpToolPolicyParts"

/** How the Google account is linked: drive.readonly or the full drive scope. */
export type GoogleDriveAccountAccess = "read" | "full"

const PRESET_OPTIONS: ToolPreset<GoogleDriveToolName>[] = [
  {
    label: "Read only",
    description: "Search and read",
    tools: GOOGLE_DRIVE_POLICY_PRESETS.readOnly.allowedTools,
  },
  {
    label: "Read + create",
    description: "Add files, never change existing ones",
    tools: GOOGLE_DRIVE_POLICY_PRESETS.readCreate.allowedTools,
  },
  {
    label: "Full access",
    description: "Edit, move and trash too",
    tools: GOOGLE_DRIVE_POLICY_PRESETS.full.allowedTools,
  },
]

const TOOL_INFO: Record<GoogleDriveToolName, { label: string; description: string }> = {
  search_files: { label: "Search files", description: "Find files and list folders" },
  get_file: { label: "File details", description: "See a file's name, type, folder and owners" },
  read_file: { label: "Read files", description: "Read Docs, Sheets, Slides and text files" },
  download_file: { label: "Download files", description: "Save files to the agent's workspace (up to 20 MB)" },
  upload_file: { label: "Upload files", description: "Upload workspace files to Drive (up to 4 MB)" },
  create_folder: { label: "Create folders", description: "Add new folders" },
  create_file: { label: "Create files", description: "Add new files, Docs and Sheets" },
  copy_file: { label: "Copy files", description: "Duplicate files; the original is unchanged" },
  update_file_content: {
    label: "Edit files",
    description: "Overwrite contents; earlier versions stay in version history",
  },
  rename_file: { label: "Rename", description: "Rename files and folders" },
  move_file: { label: "Move", description: "Move files and folders between folders" },
  trash_file: {
    label: "Move to trash",
    description: "Recoverable for 30 days; the agent can't empty the trash",
  },
}

/** Tools that change files the user already has. */
const MODIFYING_TOOLS: GoogleDriveToolName[] = [
  "update_file_content",
  "rename_file",
  "move_file",
  "trash_file",
]

interface GoogleDriveSettingsDialogProps {
  open: boolean
  onClose: () => void
  /** Staged or saved policy, or null when Drive isn't selected. */
  policy: GoogleDriveToolPolicy | null
  /** Persists the policy; rejects with a user-facing message on failure. */
  onSave: (policy: GoogleDriveToolPolicy) => Promise<void>
  /** How the Google account is linked; undefined when it isn't. */
  accountAccess?: GoogleDriveAccountAccess
  /**
   * Re-link the Google account with the other access level (opens Google's
   * consent popup). Resolves once the popup is done.
   */
  onChangeAccountAccess?: (access: GoogleDriveAccountAccess) => Promise<void>
  /** Shown when Google Drive is linked; asks to unlink it everywhere. */
  onDisconnectAccount?: () => void
  /** "chat" or "scheduled job", for copy. */
  entityLabel: string
  isMobile?: boolean
}

export function GoogleDriveSettingsDialog({
  open,
  onClose,
  policy,
  onSave,
  accountAccess,
  onChangeAccountAccess,
  onDisconnectAccount,
  entityLabel,
  isMobile = false,
}: GoogleDriveSettingsDialogProps) {
  const [tools, setTools] = useState<GoogleDriveToolName[]>([])
  const [folders, setFolders] = useState("")
  const [sharedDrives, setSharedDrives] = useState(false)
  const [ownedOnly, setOwnedOnly] = useState(false)
  const [saving, setSaving] = useState(false)
  const [relinking, setRelinking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const { handlers: dragHandlers, dragY, isDragging } = useDragToClose({
    onClose,
    enabled: isMobile,
  })

  const savedFolderIds = useMemo(() =>
    policy?.allowedFolderIds ?? (policy?.restrictToFolderId ? [policy.restrictToFolderId] : []),
    [policy]
  )

  // Reset the draft from the saved policy each time the dialog opens.
  useEffect(() => {
    if (!open) return
    setTools(policy?.allowedTools ?? [])
    setFolders(savedFolderIds.join("\n"))
    setSharedDrives(policy?.includeSharedDrives ?? false)
    setOwnedOnly(policy?.onlyOwnedFiles ?? false)
    setError(null)
    setSaving(false)
  }, [open, policy, savedFolderIds])

  const readOnlyAccount = accountAccess === "read"
  const parsedFolders = folders
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean)
    .map(parseDriveFolderId)
  const folderIds = [...new Set(parsedFolders.filter((id): id is string => id !== null))]
  const folderInvalid = parsedFolders.includes(null)

  const draft: GoogleDriveToolPolicy | null = policy && {
    ...policy,
    // Keep the canonical tool order regardless of toggle order.
    allowedTools: GOOGLE_DRIVE_TOOL_NAMES.filter((t) => tools.includes(t)),
    allowedFolderIds: folderIds.length ? folderIds : undefined,
    restrictToFolderId: undefined,
    includeSharedDrives: sharedDrives || undefined,
    onlyOwnedFiles: ownedOnly || undefined,
  }

  const dirty =
    !!policy &&
    !!draft &&
    (!sameTools(policy.allowedTools, draft.allowedTools) ||
      !sameTools([...new Set(savedFolderIds)], folderIds) ||
      !!policy.includeSharedDrives !== !!draft.includeSharedDrives ||
      !!policy.onlyOwnedFiles !== !!draft.onlyOwnedFiles)

  // A read-only Google link can't write, so only the read tools matter.
  const shownTools = readOnlyAccount ? GOOGLE_DRIVE_READ_TOOLS : GOOGLE_DRIVE_TOOL_NAMES
  const effectiveTools = tools.filter((t) => shownTools.includes(t))
  const canChangeFiles = !readOnlyAccount && tools.some((t) => MODIFYING_TOOLS.includes(t))

  function toggleTool(tool: GoogleDriveToolName) {
    setTools((prev) => (prev.includes(tool) ? prev.filter((t) => t !== tool) : [...prev, tool]))
  }

  async function handleSave() {
    if (!draft) return
    setSaving(true)
    setError(null)
    try {
      await onSave(draft)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save Google Drive settings")
    } finally {
      setSaving(false)
    }
  }

  async function handleChangeAccess(access: GoogleDriveAccountAccess) {
    if (!onChangeAccountAccess) return
    setRelinking(true)
    setError(null)
    try {
      await onChangeAccountAccess(access)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't change Google Drive access")
    } finally {
      setRelinking(false)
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
                  <GoogleDriveIcon className="h-4 w-4" />
                  Google Drive settings
                </>
              }
            />
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-5 text-sm">
            {draft ? (
              <>
                {readOnlyAccount ? (
                  <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground">
                    <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      Google blocks writes for this account. You can still choose which read tools
                      and folders this {entityLabel} can access.
                    </span>
                  </div>
                ) : (
                  <div>
                    <AccessPresetPicker
                      id="google-drive-access-heading"
                      presets={PRESET_OPTIONS}
                      tools={tools}
                      onSelect={setTools}
                    />
                    <p className="mt-1.5 text-xs text-muted-foreground">
                      Save to apply these permissions to this {entityLabel}. No Google sign-in needed.
                    </p>
                  </div>
                )}

                <section aria-labelledby="google-drive-tools-heading">
                  <SectionHeading id="google-drive-tools-heading">Tools</SectionHeading>
                  <div className="rounded-lg border border-border divide-y divide-border">
                    {shownTools.map((tool) => (
                      <ToolSwitchRow
                        key={tool}
                        label={TOOL_INFO[tool].label}
                        description={TOOL_INFO[tool].description}
                        checked={tools.includes(tool)}
                        warn={MODIFYING_TOOLS.includes(tool)}
                        onToggle={() => toggleTool(tool)}
                      />
                    ))}
                  </div>
                  {effectiveTools.length === 0 && (
                    <p className="mt-1.5 text-xs text-destructive">
                      Enable at least one tool, or remove Google Drive from this {entityLabel}.
                    </p>
                  )}
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    The agent can never permanently delete files, empty the trash, or change
                    sharing.
                  </p>
                </section>

                <section aria-labelledby="google-drive-limits-heading" className="space-y-3">
                  <SectionHeading id="google-drive-limits-heading">Limits</SectionHeading>
                  <Field
                    id="google-drive-folder"
                    label="Allowed folders"
                    hint={
                      folderInvalid ? (
                        <span className="text-destructive">
                          Enter a Drive folder link or ID for each entry.
                        </span>
                      ) : (
                        "Enter folder links or IDs, one per line. Includes subfolders. Leave blank for all accessible folders."
                      )
                    }
                  >
                    <Textarea
                      id="google-drive-folder"
                      value={folders}
                      onChange={(e) => setFolders(e.target.value)}
                      placeholder="All accessible folders"
                      rows={3}
                      autoComplete="off"
                      spellCheck={false}
                      aria-invalid={folderInvalid}
                    />
                  </Field>
                  <div className="rounded-lg border border-border divide-y divide-border">
                    <ToolSwitchRow
                      label="Shared drives"
                      description="Include shared drives you can access"
                      checked={sharedDrives}
                      onToggle={() => setSharedDrives((v) => !v)}
                    />
                    <ToolSwitchRow
                      label="Only change files I own"
                      description={
                        canChangeFiles
                          ? "Never edit, rename, move or trash files others shared with you"
                          : "Applies to editing, renaming, moving and trashing, which are off"
                      }
                      checked={ownedOnly}
                      disabled={readOnlyAccount}
                      onToggle={() => setOwnedOnly((v) => !v)}
                    />
                  </div>
                </section>
              </>
            ) : (
              <p className="text-muted-foreground">
                Google Drive isn&apos;t attached to this {entityLabel}. Select it in the MCP list
                to attach it, then come back here to choose what the agent can do.
              </p>
            )}

            {accountAccess && (
              <section
                aria-labelledby="google-drive-account-heading"
                className="rounded-lg border border-border px-3 py-2.5 space-y-2"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div id="google-drive-account-heading" className="font-medium">
                      Google account access
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {readOnlyAccount
                        ? "Linked read-only, for every chat and scheduled job."
                        : "Google allows reads and writes. This account setting applies to every chat and scheduled job."}
                    </div>
                  </div>
                  {onDisconnectAccount && (
                    <button
                      type="button"
                      onClick={onDisconnectAccount}
                      className="flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/10 transition-colors cursor-pointer"
                    >
                      <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
                      Disconnect
                    </button>
                  )}
                </div>
                {onChangeAccountAccess && (
                  <button
                    type="button"
                    disabled={relinking}
                    onClick={() => handleChangeAccess(readOnlyAccount ? "full" : "read")}
                    className="flex items-center gap-1.5 text-xs font-medium text-primary hover:underline disabled:opacity-50 cursor-pointer"
                  >
                    {relinking && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                    {readOnlyAccount
                      ? "Authorize account-wide writes with Google"
                      : "Authorize account-wide read-only access with Google"}
                  </button>
                )}
              </section>
            )}

            {!draft && error && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive"
              >
                <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {error}
              </div>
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
                disabled={!dirty || effectiveTools.length === 0 || folderInvalid}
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
