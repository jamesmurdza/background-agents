"use client"

import { useCallback, useEffect, useState } from "react"
import { getElectronAPI } from "@/lib/hooks/useElectron"
import { requestBrowserNotificationPermission } from "@/lib/notify"

export interface UsePushSubscriptionResult {
  /** Whether this browser has an active subscription the server knows about */
  subscribed: boolean
  /** Whether push is usable at all here (API support, and not Electron) */
  supported: boolean
  /** True while the initial subscription-state check is in flight */
  loading: boolean
  /** Why the last subscribe() attempt failed, in words the user can act on; null otherwise */
  error: string | null
  /** Requests notification permission, subscribes, and registers with the server. Returns whether it succeeded. */
  subscribe: () => Promise<boolean>
  /** Unsubscribes locally and unregisters from the server. Best-effort — never throws. */
  unsubscribe: () => Promise<void>
}

/** PushManager wants the VAPID public key as a raw byte array, not base64url text. */
function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/")
  const rawData = atob(base64)
  const outputArray = new Uint8Array(rawData.length)
  for (let i = 0; i < rawData.length; i++) outputArray[i] = rawData.charCodeAt(i)
  return outputArray
}

function pushApisSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    // Electron keeps using its own native notifications — see lib/notify.ts.
    !getElectronAPI()
  )
}

async function postSubscription(subscription: PushSubscription): Promise<void> {
  const json = subscription.toJSON()
  const res = await fetch("/api/user/push-subscriptions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys }),
  })
  if (!res.ok) throw new Error(`Failed to register push subscription (${res.status})`)
}

/**
 * Subscribes this registration with the push manager, then registers the
 * subscription with the server via `post`. If `post` fails, the browser is
 * left subscribed with no matching server row — reloading Settings would
 * then read the dangling local subscription and show the toggle as on. So on
 * a `post` failure this rolls the local subscription back (best-effort; a
 * failure there is logged but never masks the original error) before
 * rethrowing.
 *
 * Pulled out of subscribe() so this sequence can be unit-tested with mocked
 * registration/post objects, without a real PushManager or DOM.
 */
export async function subscribeAndRegister(
  registration: ServiceWorkerRegistration,
  publicKey: string,
  post: (subscription: PushSubscription) => Promise<void>
): Promise<PushSubscription> {
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(publicKey),
  })
  try {
    await post(subscription)
  } catch (err) {
    try {
      await subscription.unsubscribe()
    } catch (unsubErr) {
      console.error("[push] failed to roll back the local subscription after a failed registration", unsubErr)
    }
    throw err
  }
  return subscription
}

/** How long revokePushSubscription() waits before giving up, so sign-out is never blocked on it. */
const REVOKE_TIMEOUT_MS = 3000

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err: unknown) => {
        clearTimeout(timer)
        reject(err)
      }
    )
  })
}

async function findAndRevokeSubscription(): Promise<void> {
  const registration = await navigator.serviceWorker.getRegistration()
  const subscription = await registration?.pushManager.getSubscription()
  if (!subscription) return
  const endpoint = subscription.endpoint
  await subscription.unsubscribe()
  await fetch("/api/user/push-subscriptions", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint }),
  })
}

/**
 * Revokes this browser's push subscription, if any: unsubscribes locally and
 * deletes the server-side row. Not a React hook — call it directly (e.g.
 * right before next-auth's signOut(), see lib/sign-out.ts) so a subscription
 * doesn't outlive the account that created it. On a shared device, a stale
 * subscription left behind on sign-out would otherwise keep notifying about
 * the signed-out account's chat titles once someone else signs in.
 *
 * Never throws, and gives up after ~3s — a subscription that fails to revoke
 * is a privacy wart, not worth stalling sign-out over.
 */
export async function revokePushSubscription(): Promise<void> {
  if (!pushApisSupported()) return
  try {
    await withTimeout(findAndRevokeSubscription(), REVOKE_TIMEOUT_MS)
  } catch (err) {
    console.error("[push] failed to revoke the subscription on sign-out", err)
  }
}

/**
 * Manages this browser's web push subscription: whether it's currently
 * subscribed, and subscribe()/unsubscribe() to change that — used by the
 * "Push notifications" toggle in Settings (NotificationsSection.tsx).
 *
 * The subscribed state is per-browser (a PushManager subscription belongs to
 * this service worker registration, not the signed-in account), so it's read
 * directly from the browser rather than through user settings.
 */
export function usePushSubscription(): UsePushSubscriptionResult {
  const [subscribed, setSubscribed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const supported = pushApisSupported()

  useEffect(() => {
    if (!supported) {
      setLoading(false)
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const registration = await navigator.serviceWorker.register("/sw.js")
        const existing = await registration.pushManager.getSubscription()
        if (!cancelled) setSubscribed(!!existing)
      } catch (err) {
        console.error("[push] failed to read the existing subscription", err)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [supported])

  const subscribe = useCallback(async (): Promise<boolean> => {
    if (!supported) return false
    setError(null)
    const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
    if (!publicKey) {
      console.warn("[push] NEXT_PUBLIC_VAPID_PUBLIC_KEY is unset; push is disabled on this deployment")
      setError("Push notifications aren't set up on this server.")
      return false
    }

    // Subscribing with userVisibleOnly implies showing a notification for
    // every push, so request the same permission the hidden-tab browser
    // notification path needs (lib/notify.ts) up front.
    const permission = await requestBrowserNotificationPermission()
    if (permission === "denied") {
      setError("Notifications are blocked for this site. Allow them in your browser's site settings, then try again.")
      return false
    }
    if (permission !== "granted") {
      setError("Notification permission wasn't granted.")
      return false
    }

    try {
      await navigator.serviceWorker.register("/sw.js")
      // subscribe() needs an *active* worker; the registration register()
      // returns can still be installing on first use.
      const registration = await navigator.serviceWorker.ready
      await subscribeAndRegister(registration, publicKey, postSubscription)
      setSubscribed(true)
      return true
    } catch (err) {
      console.error("[push] failed to subscribe", err)
      setError(`Couldn't turn on push notifications: ${err instanceof Error ? err.message : String(err)}`)
      setSubscribed(false)
      return false
    }
  }, [supported])

  const unsubscribe = useCallback(async (): Promise<void> => {
    if (!supported) return
    setError(null)
    await revokePushSubscription()
    setSubscribed(false)
  }, [supported])

  return { subscribed, supported, loading, error, subscribe, unsubscribe }
}
