"use client"

import { useEffect } from "react"
import { NAVIGATE_TO_CHAT_EVENT, type NavigateToChatEventDetail } from "@/lib/notify"

interface ServiceWorkerNavigateMessage {
  type?: string
  chatId?: string
}

/**
 * Relays the "notify:navigate-to-chat" postMessage the service worker sends
 * when a push notification is clicked (public/sw.js) into the same
 * NAVIGATE_TO_CHAT_EVENT the in-app toast and hidden-tab browser notification
 * paths already dispatch (lib/notify.ts) — so app/page.tsx's one listener
 * handles all three. Mounted once at the app root so it's listening whether
 * or not Settings is open.
 */
export function PushMessageBridge() {
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return

    const handleMessage = (event: MessageEvent<ServiceWorkerNavigateMessage>) => {
      if (event.data?.type !== "notify:navigate-to-chat" || !event.data.chatId) return
      window.dispatchEvent(
        new CustomEvent<NavigateToChatEventDetail>(NAVIGATE_TO_CHAT_EVENT, {
          detail: { chatId: event.data.chatId },
        })
      )
    }

    navigator.serviceWorker.addEventListener("message", handleMessage)
    return () => navigator.serviceWorker.removeEventListener("message", handleMessage)
  }, [])

  return null
}
