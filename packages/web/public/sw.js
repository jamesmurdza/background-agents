// Service worker for web push notifications (lib/hooks/usePushSubscription.ts).
// Deliberately minimal: no asset caching, no offline support — its only job
// is to show a notification for a push the server sent, and to route a click
// on it back into an open tab (or open one).

self.addEventListener("push", (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch (err) {
    console.warn("[sw] failed to parse push payload", err)
  }

  const title = data.title || "Background Agents"
  const options = {
    body: data.body || "",
    tag: data.chatId ? `chat-${data.chatId}` : undefined,
    data: { chatId: data.chatId },
  }

  event.waitUntil(
    (async () => {
      // A focused tab already shows the in-app toast, so skip the OS
      // notification there — but only on Chromium, which allows a push that
      // shows nothing while the site is focused. Safari/WebKit revokes the
      // push subscription after a few pushes that show no notification, so
      // every other browser always shows it. `userAgentData` exists only in
      // Chromium (a feature check, not UA sniffing).
      if ("userAgentData" in self.navigator) {
        try {
          const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true })
          if (windows.some((client) => client.focused)) return
        } catch (err) {
          // Can't tell whether a tab is focused: show it rather than risk
          // dropping the notification.
          console.warn("[sw] failed to check for a focused window", err)
        }
      }
      await self.registration.showNotification(title, options)
    })()
  )
})

self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  const chatId = event.notification.data && event.notification.data.chatId

  event.waitUntil(
    (async () => {
      const allClients = await self.clients.matchAll({ type: "window", includeUncontrolled: true })
      for (const client of allClients) {
        if ("focus" in client) {
          await client.focus()
          if (chatId) {
            // The page's own navigate-to-chat handling (NAVIGATE_TO_CHAT_EVENT
            // in lib/notify.ts) lives in window, not reachable directly from a
            // service worker — relay it through postMessage instead. See the
            // "message" listener registered in usePushSubscription.ts.
            client.postMessage({ type: "notify:navigate-to-chat", chatId })
          }
          return
        }
      }
      // No open tab to focus: just open the app at its root. The app
      // doesn't currently read a chat id from the URL on load, so this
      // can't deep-link straight to the chat — acceptable for now, since
      // this only matters when every tab was closed.
      if (self.clients.openWindow) {
        await self.clients.openWindow("/")
      }
    })()
  )
})
