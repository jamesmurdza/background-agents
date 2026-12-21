"use client"

/**
 * GoogleContactsSettingsDialog — per-connection Google Contacts scoping
 * (access preset, individual tools) plus the Google account unlink. Changes
 * are edited locally and saved together; /api/mcp/google-contacts enforces the
 * saved policy on the agent's next tool call.
 */

import { useEffect, useState } from "react"
import * as Dialog from "@radix-ui/react-dialog"
import { AlertCircle } from "lucide-react"
import {
  GOOGLE_CONTACTS_POLICY_PRESETS,
  GOOGLE_CONTACTS_TOOL_NAMES,
  type GoogleContactsToolName,
  type GoogleContactsToolPolicy,
} from "@background-agents/mcp/google-contacts/policy"
import { GoogleContactsIcon } from "@/components/icons/google-contacts-icon"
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

const PRESET_OPTIONS: ToolPreset<GoogleContactsToolName>[] = [
  {
    label: "Look up",
    description: "Search and open contacts",
    tools: GOOGLE_CONTACTS_POLICY_PRESETS.lookupOnly.allowedTools,
  },
  {
    label: "Read all",
    description: "Browse the address book too",
    tools: GOOGLE_CONTACTS_POLICY_PRESETS.readOnly.allowedTools,
  },
]

const TOOL_INFO: Record<GoogleContactsToolName, { label: string; description: string }> = {
  search_contacts: { label: "Search contacts", description: "Find people by name, email or phone" },
  list_contacts: { label: "List contacts", description: "Page through the whole address book" },
  get_contact: { label: "Read contacts", description: "Open a contact's details" },
}

interface GoogleContactsSettingsDialogProps {
  open: boolean
  onClose: () => void
  /** Staged or saved policy, or null when Google Contacts isn't selected. */
  policy: GoogleContactsToolPolicy | null
  /** Persists the policy; rejects with a user-facing message on failure. */
  onSave: (policy: GoogleContactsToolPolicy) => Promise<void>
  /** Shown when the Google account is linked; asks to unlink it everywhere. */
  onDisconnectAccount?: () => void
  /** "chat" or "scheduled job", for copy. */
  entityLabel: string
  isMobile?: boolean
}

export function GoogleContactsSettingsDialog({
  open,
  onClose,
  policy,
  onSave,
  onDisconnectAccount,
  entityLabel,
  isMobile = false,
}: GoogleContactsSettingsDialogProps) {
  const [tools, setTools] = useState<GoogleContactsToolName[]>([])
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

  const draft: GoogleContactsToolPolicy | null = policy && {
    ...policy,
    // Keep the canonical tool order regardless of toggle order.
    allowedTools: GOOGLE_CONTACTS_TOOL_NAMES.filter((t) => tools.includes(t)),
  }

  const dirty = !!policy && !!draft && !sameTools(policy.allowedTools, draft.allowedTools)

  function toggleTool(tool: GoogleContactsToolName) {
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
      setError(err instanceof Error ? err.message : "Couldn't save Google Contacts settings")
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
                  <GoogleContactsIcon className="h-4 w-4" />
                  Google Contacts settings
                </>
              }
            />
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-5 text-sm">
            {draft ? (
              <>
                <AccessPresetPicker
                  id="google-contacts-access-heading"
                  presets={PRESET_OPTIONS}
                  tools={tools}
                  onSelect={setTools}
                />

                <section aria-labelledby="google-contacts-tools-heading">
                  <SectionHeading id="google-contacts-tools-heading">Tools</SectionHeading>
                  <div className="rounded-lg border border-border divide-y divide-border">
                    {GOOGLE_CONTACTS_TOOL_NAMES.map((tool) => (
                      <ToolSwitchRow
                        key={tool}
                        label={TOOL_INFO[tool].label}
                        description={TOOL_INFO[tool].description}
                        checked={tools.includes(tool)}
                        onToggle={() => toggleTool(tool)}
                      />
                    ))}
                  </div>
                  {tools.length === 0 && (
                    <p className="mt-1.5 text-xs text-destructive">
                      Enable at least one tool, or remove Google Contacts from this {entityLabel}.
                    </p>
                  )}
                </section>
              </>
            ) : (
              <p className="text-muted-foreground">
                Google Contacts isn&apos;t attached to this {entityLabel}. Select it in the MCP
                list to attach it, then come back here to choose what the agent can do.
              </p>
            )}

            {onDisconnectAccount && (
              <AccountUnlinkSection
                id="google-contacts-account-heading"
                title="Google account"
                description="Unlinking removes Google Contacts from every chat and scheduled job."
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
