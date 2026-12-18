/**
 * Cross-environment notifications.
 *
 * - In the Electron desktop app: shows a native OS notification (clicking it
 *   focuses the window and navigates to the chat).
 * - In the browser, while the tab is hidden and permission was granted: shows
 *   a native browser notification (clicking it focuses the window and
 *   navigates to the chat).
 * - In the browser otherwise: shows an in-app toast.
 *
 * This is a plain module (not a hook) so it can be called from anywhere,
 * including inside event-source callbacks.
 */

import { getElectronAPI } from "@/lib/hooks/useElectron"
import { useToastStore } from "@/lib/stores/toast-store"
import {
  buildCompletionNotificationText,
  type CompletionPush,
} from "@/lib/notification-text"

export interface NotifyOptions {
  title: string
  body?: string
  /** Chat to focus/navigate to when the notification is clicked */
  chatId?: string
  /** Play a short notification sound */
  sound?: boolean
}

/**
 * Fired on `window` when a notification (an in-app toast click, or a native OS
 * notification click relayed from Electron) should bring a chat into view.
 * The chat page listens for this to select the chat and scroll to the
 * relevant message, even if the chat is already open but scrolled up.
 */
export const NAVIGATE_TO_CHAT_EVENT = "notify:navigate-to-chat"

export interface NavigateToChatEventDetail {
  chatId: string
}

/**
 * Play a short notification chime using the Web Audio API, so we don't need
 * to ship an audio asset. Best-effort: silently no-ops if audio is
 * unavailable or blocked (e.g. before the user has interacted with the page).
 */
function playNotificationSound(): void {
  if (typeof window === "undefined") return
  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctx) return
    const ctx = new Ctx()
    const now = ctx.currentTime

    const gain = ctx.createGain()
    gain.connect(ctx.destination)
    // Quick fade in/out to avoid clicks.
    gain.gain.setValueAtTime(0.0001, now)
    gain.gain.exponentialRampToValueAtTime(0.15, now + 0.01)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.35)

    const osc = ctx.createOscillator()
    osc.type = "sine"
    // Two-note rising chime.
    osc.frequency.setValueAtTime(660, now)
    osc.frequency.setValueAtTime(880, now + 0.12)
    osc.connect(gain)
    osc.start(now)
    osc.stop(now + 0.36)
    osc.onended = () => ctx.close().catch(() => {})
  } catch {
    // Ignore — sound is a nice-to-have.
  }
}

/**
 * Request permission to show browser notifications. Must be called inside a
 * user gesture (e.g. a click handler) — browsers ignore/ignore-with-warning a
 * `requestPermission()` call made outside one.
 *
 * Returns "unsupported" when the Notification API isn't available, or when
 * running in Electron (which uses its own native notifications instead).
 * Never calls `requestPermission()` when permission has already been decided
 * ("granted"/"denied") — it just returns the current value.
 */
export async function requestBrowserNotificationPermission(): Promise<
  NotificationPermission | "unsupported"
> {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported"
  if (getElectronAPI()) return "unsupported"

  if (Notification.permission === "default") {
    return Notification.requestPermission()
  }
  return Notification.permission
}

export function notify({ title, body, chatId, sound }: NotifyOptions): void {
  if (sound) playNotificationSound()

  const electron = getElectronAPI()

  if (electron) {
    // Native local notification in the desktop app
    electron.showNotification({ title, body: body ?? "", chatId })
    return
  }

  // Browser, tab hidden, permission already granted: a native OS
  // notification can reach the user even though there's no visible toast
  // host to render into.
  if (
    typeof window !== "undefined" &&
    "Notification" in window &&
    Notification.permission === "granted" &&
    typeof document !== "undefined" &&
    document.visibilityState === "hidden"
  ) {
    try {
      const notification = new Notification(title, {
        body,
        tag: chatId ? `chat-${chatId}` : undefined,
      })
      notification.onclick = () => {
        window.focus()
        notification.close()
        if (chatId) {
          window.dispatchEvent(
            new CustomEvent<NavigateToChatEventDetail>(NAVIGATE_TO_CHAT_EVENT, {
              detail: { chatId },
            })
          )
        }
      }
      return
    } catch (err) {
      console.warn("[notify] browser notification failed, falling back to toast", err)
      // Fall through to the toast below.
    }
  }

  // Browser: in-app toast
  useToastStore.getState().addToast({ title, body, chatId })
}

/**
 * Notify about an agent completion. Both the "finished" and "committed" facts
 * are delivered as a SINGLE notification when both apply — firing two separate
 * OS notifications in the same tick causes macOS to coalesce them (the second
 * silently replaces the first).
 */
export function notifyCompletion(info: {
  chatName?: string
  status: "completed" | "error"
  /** Whether the "agent finished" message should be included */
  finished: boolean
  /** Present when a push delivered changes and the user wants commit alerts */
  push?: CompletionPush
  chatId?: string
  sound?: boolean
}): void {
  const { chatId, sound, ...textInfo } = info
  const { title, body } = buildCompletionNotificationText(textInfo)
  notify({ title, body, chatId, sound })
}
