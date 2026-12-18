"use client"

import { Bell } from "lucide-react"
import { SettingsRow, ToggleSwitch, MobileSectionHeader } from "./shared"
import { requestBrowserNotificationPermission } from "@/lib/notify"

interface NotificationsSectionProps {
  isMobile: boolean
  notifyOnAgentFinished: boolean
  setNotifyOnAgentFinished: (next: boolean) => void
  notifyOnAgentCommitted: boolean
  setNotifyOnAgentCommitted: (next: boolean) => void
  notificationSound: boolean
  setNotificationSound: (next: boolean) => void
}

/**
 * Notification preferences. On the desktop app these surface as native OS
 * notifications; in the browser they surface as in-app toasts while the tab
 * is visible, or a native browser notification while it's hidden (once the
 * user has granted permission).
 */
export function NotificationsSection({
  isMobile,
  notifyOnAgentFinished,
  setNotifyOnAgentFinished,
  notifyOnAgentCommitted,
  setNotifyOnAgentCommitted,
  notificationSound,
  setNotificationSound,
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
    </div>
  )
}
