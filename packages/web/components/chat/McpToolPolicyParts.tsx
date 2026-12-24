"use client"

/**
 * Building blocks shared by the settings dialogs of the MCP servers we host
 * ourselves (GmailSettingsDialog, GoogleDriveSettingsDialog,
 * GoogleContactsSettingsDialog): access presets, per-tool switches and the
 * account unlink row.
 */

import { Unlink } from "lucide-react"
import { cn } from "@/lib/utils"

export interface ToolPreset<Tool extends string> {
  label: string
  description: string
  tools: Tool[]
}

export function sameTools(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((t) => b.includes(t))
}

export function SectionHeading({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <h3
      id={id}
      className="mb-2 flex items-center text-xs font-medium uppercase tracking-wide text-muted-foreground"
    >
      {children}
    </h3>
  )
}

/** "Access" section: one radio per preset, plus a "Custom" tag when none match. */
export function AccessPresetPicker<Tool extends string>({
  id,
  presets,
  tools,
  onSelect,
}: {
  id: string
  presets: ToolPreset<Tool>[]
  tools: Tool[]
  onSelect: (tools: Tool[]) => void
}) {
  const activePreset = presets.find((p) => sameTools(tools, p.tools))
  return (
    <section aria-labelledby={id}>
      <SectionHeading id={id}>
        Access
        {!activePreset && (
          <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium normal-case tracking-normal text-muted-foreground">
            Custom
          </span>
        )}
      </SectionHeading>
      <div role="radiogroup" aria-labelledby={id} className="grid grid-cols-3 gap-1.5">
        {presets.map((preset) => {
          const selected = preset === activePreset
          return (
            <button
              key={preset.label}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => onSelect(preset.tools)}
              className={cn(
                "rounded-lg border px-2 py-2 text-left transition-colors cursor-pointer",
                selected ? "border-primary/50 bg-primary/10" : "border-border hover:bg-accent"
              )}
            >
              <div className={cn("text-xs font-medium", selected && "text-primary")}>
                {preset.label}
              </div>
              <div className="mt-0.5 text-[11px] leading-tight text-muted-foreground">
                {preset.description}
              </div>
            </button>
          )
        })}
      </div>
    </section>
  )
}

export function ToolSwitchRow({
  label,
  description,
  checked,
  warn,
  disabled,
  onToggle,
}: {
  label: string
  description: string
  checked: boolean
  /** Highlights a tool that acts without the user's review when it's on. */
  warn?: boolean
  disabled?: boolean
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={onToggle}
      className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-accent/50 transition-colors cursor-pointer first:rounded-t-lg last:rounded-b-lg disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
    >
      <div className="min-w-0 flex-1">
        <div className="text-sm">{label}</div>
        <div className={cn("text-xs", warn && checked ? "text-amber-600 dark:text-amber-500" : "text-muted-foreground")}>
          {description}
        </div>
      </div>
      <span
        aria-hidden="true"
        className={cn(
          "flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition-colors",
          checked ? "bg-primary" : "bg-muted-foreground/30"
        )}
      >
        <span
          className={cn(
            "h-3 w-3 rounded-full bg-background transition-transform",
            checked ? "translate-x-3" : "translate-x-0"
          )}
        />
      </span>
    </button>
  )
}

/** Row with a Disconnect button that unlinks the account everywhere. */
export function AccountUnlinkSection({
  id,
  title,
  description,
  onDisconnect,
}: {
  id: string
  title: string
  description: string
  onDisconnect: () => void
}) {
  return (
    <section
      aria-labelledby={id}
      className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2.5"
    >
      <div className="min-w-0">
        <div id={id} className="font-medium">{title}</div>
        <div className="text-xs text-muted-foreground">{description}</div>
      </div>
      <button
        type="button"
        onClick={onDisconnect}
        className="flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/10 transition-colors cursor-pointer"
      >
        <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
        Disconnect
      </button>
    </section>
  )
}

/** Labeled input with a hint underneath. */
export function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string
  label: string
  hint: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium">
        {label}
      </label>
      {children}
      <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
    </div>
  )
}
