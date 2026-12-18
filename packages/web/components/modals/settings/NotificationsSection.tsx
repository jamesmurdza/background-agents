"use client"

import { useState } from "react"
import { Bell } from "lucide-react"
import { SettingsRow, ToggleSwitch, MobileSectionHeader } from "./shared"
import { requestBrowserNotificationPermission } from "@/lib/notify"
import { usePushSubscription } from "@/lib/hooks/usePushSubscription"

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
 * user has granted permission). "Push notifications" below additionally
 * reaches the user while the tab is closed (web-push), on a per-browser
 * opt-in — unlike the three toggles above, that one isn't a user setting:
 * it tracks this browser's own PushManager subscription.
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
    </div>
  )
}
