"use client"

import { useState } from "react"
import { Bell } from "lucide-react"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import type { EmailScheduledRuns } from "@/lib/types"
import { SettingsRow, ToggleSwitch, MobileSectionHeader } from "./shared"
import { requestBrowserNotificationPermission } from "@/lib/notify"
import { usePushSubscription } from "@/lib/hooks/usePushSubscription"

const emailScheduledRunsOptions: { value: EmailScheduledRuns; label: string }[] = [
  { value: "failures", label: "Only failures" },
  { value: "all", label: "Every run" },
  { value: "off", label: "Off" },
]

interface NotificationsSectionProps {
  isMobile: boolean
  notifyOnAgentFinished: boolean
  setNotifyOnAgentFinished: (next: boolean) => void
  notifyOnAgentCommitted: boolean
  setNotifyOnAgentCommitted: (next: boolean) => void
  notificationSound: boolean
  setNotificationSound: (next: boolean) => void
  emailScheduledRuns: EmailScheduledRuns
  setEmailScheduledRuns: (next: EmailScheduledRuns) => void
  /** The signed-in user's address, where scheduled-run emails go. */
  email: string | null
}

/**
 * Notification preferences. On the desktop app these surface as native OS
 * notifications; in the browser they surface as in-app toasts while the tab
 * is visible, or a native browser notification while it's hidden (once the
 * user has granted permission). "Push notifications" below additionally
 * reaches the user while the tab is closed (web-push), on a per-browser
 * opt-in — unlike the three toggles above, that one isn't a user setting:
 * it tracks this browser's own PushManager subscription. Scheduled-run emails
 * are sent server-side by the agent-lifecycle cron.
 */
export function NotificationsSection({
  isMobile,
  notifyOnAgentFinished,
  setNotifyOnAgentFinished,
  notifyOnAgentCommitted,
  setNotifyOnAgentCommitted,
  notificationSound,
  setNotificationSound,
  emailScheduledRuns,
  setEmailScheduledRuns,
  email,
}: NotificationsSectionProps) {
  // Request browser notification permission inside the click (a user
  // gesture) when a toggle is turned on, so Electron's native notifications
  // and the sound toggle are unaffected, and turning a toggle off never
  // prompts.
  const handleSetNotifyOnAgentFinished = (next: boolean) => {
    if (next) void requestBrowserNotificationPermission()
    setNotifyOnAgentFinished(next)
  }
  const handleSetNotifyOnAgentCommitted = (next: boolean) => {
    if (next) void requestBrowserNotificationPermission()
    setNotifyOnAgentCommitted(next)
  }

  const { subscribed, supported, loading, error: pushError, subscribe, unsubscribe } = usePushSubscription()
  const [pushPending, setPushPending] = useState(false)
  const handleTogglePush = async (next: boolean) => {
    setPushPending(true)
    try {
      if (next) await subscribe()
      else await unsubscribe()
    } finally {
      setPushPending(false)
    }
  }

  return (
    <div>
      {isMobile && <MobileSectionHeader icon={Bell} label="Notifications" />}
      <SettingsRow
        label="Agent finished"
        description="Notify me when an agent finishes a turn."
      >
        <ToggleSwitch checked={notifyOnAgentFinished} onChange={handleSetNotifyOnAgentFinished} />
      </SettingsRow>
      <SettingsRow
        label="Agent committed changes"
        description="Notify me when an agent pushes new commits."
      >
        <ToggleSwitch checked={notifyOnAgentCommitted} onChange={handleSetNotifyOnAgentCommitted} />
      </SettingsRow>
      <SettingsRow
        label="Play a sound"
        description="Play a sound when a notification is shown."
      >
        <ToggleSwitch checked={notificationSound} onChange={setNotificationSound} />
      </SettingsRow>
      {supported && (
        <SettingsRow
          label="Push notifications"
          description={
            <>
              Notify this browser even when it&apos;s closed. Requires permission; on iPhone, the site must be installed to the home screen.
              {pushError && (
                <span role="alert" className="mt-1 block text-destructive">
                  {pushError}
                </span>
              )}
            </>
          }
        >
          <ToggleSwitch
            checked={subscribed}
            onChange={(next) => void handleTogglePush(next)}
            disabled={loading || pushPending}
          />
        </SettingsRow>
      )}
      <SettingsRow
        label="Email for scheduled agents"
        description={
          email
            ? `Email ${email} when a scheduled agent run finishes, with links to the chat and PR. Individual jobs can opt out in their options.`
            : "Your account has no email address, so no emails can be sent."
        }
      >
        <Select
          value={emailScheduledRuns}
          onValueChange={(v) => setEmailScheduledRuns(v as EmailScheduledRuns)}
          disabled={!email}
        >
          <SelectTrigger className="w-44">
            <SelectValue placeholder="Select" />
          </SelectTrigger>
          <SelectContent>
            {emailScheduledRunsOptions.map((opt) => (
              <SelectItem key={opt.value} value={opt.value}>
                {opt.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingsRow>
    </div>
  )
}
