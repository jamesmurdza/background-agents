"use client"

/**
 * GoogleDriveSettingsDialog — per-connection Google Drive scoping (access
 * preset, individual tools) plus the Google Drive account unlink. Changes are
 * edited locally and saved together; /api/mcp/google-drive enforces the saved
 * policy on the agent's next tool call.
 */

import { useEffect, useState } from "react"
import * as Dialog from "@radix-ui/react-dialog"
import { AlertCircle } from "lucide-react"
import {
  GOOGLE_DRIVE_POLICY_PRESETS,
  GOOGLE_DRIVE_TOOL_NAMES,
  type GoogleDriveToolName,
  type GoogleDriveToolPolicy,
} from "@background-agents/mcp/google-drive/policy"
import { GoogleDriveIcon } from "@/components/icons/google-drive-icon"
import { DialogFooter } from "@/components/ui/dialog-parts"
import { ModalHeader, focusChatPrompt } from "@/components/ui/modal-header"
import { useDragToClose } from "@/lib/hooks/useDragToClose"
import { cn, MODAL_OVERLAY_CLASS } from "@/lib/utils"
import {
  AccessPresetPicker,
  AccountUnlinkSection,
  SectionHeading,
  sameTools,
  type ToolPreset,
  ToolSwitchRow,
} from "./McpToolPolicyParts"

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
  /** Saved policy of this chat's/job's Drive row; null when Drive isn't attached. */
  policy: GoogleDriveToolPolicy | null
  /** Persists the policy; rejects with a user-facing message on failure. */
  onSave: (policy: GoogleDriveToolPolicy) => Promise<void>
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
  onDisconnectAccount,
  entityLabel,
  isMobile = false,
}: GoogleDriveSettingsDialogProps) {
  const [tools, setTools] = useState<GoogleDriveToolName[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const { handlers: dragHandlers, dragY, isDragging } = useDragToClose({
    onClose,
    enabled: isMobile,
  })

  // Reset the draft from the saved policy each time the dialog opens.
  useEffect(() => {
    if (!open) return
    setTools(policy?.allowedTools ?? [])
    setError(null)
    setSaving(false)
  }, [open, policy])

  const draft: GoogleDriveToolPolicy | null = policy && {
    ...policy,
    // Keep the canonical tool order regardless of toggle order.
    allowedTools: GOOGLE_DRIVE_TOOL_NAMES.filter((t) => tools.includes(t)),
  }

  const dirty = !!policy && !!draft && !sameTools(policy.allowedTools, draft.allowedTools)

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
                <AccessPresetPicker
                  id="google-drive-access-heading"
                  presets={PRESET_OPTIONS}
                  tools={tools}
                  onSelect={setTools}
                />

                <section aria-labelledby="google-drive-tools-heading">
                  <SectionHeading id="google-drive-tools-heading">Tools</SectionHeading>
                  <div className="rounded-lg border border-border divide-y divide-border">
                    {GOOGLE_DRIVE_TOOL_NAMES.map((tool) => (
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
                  {tools.length === 0 && (
                    <p className="mt-1.5 text-xs text-destructive">
                      Enable at least one tool, or remove Google Drive from this {entityLabel}.
                    </p>
                  )}
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    The agent can never permanently delete files, empty the trash, or change
                    sharing.
                  </p>
                </section>
              </>
            ) : (
              <p className="text-muted-foreground">
                Google Drive isn&apos;t attached to this {entityLabel}. Select it in the MCP list
                to attach it, then come back here to choose what the agent can do.
              </p>
            )}

            {onDisconnectAccount && (
              <AccountUnlinkSection
                id="google-drive-account-heading"
                title="Google Drive account"
                description="Unlinking removes Google Drive from every chat and scheduled job."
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
                disabled={!dirty || tools.length === 0}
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
