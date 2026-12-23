import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { subscribeAndRegister, revokePushSubscription } from "./usePushSubscription"

/** Minimal PushSubscription-shaped mock; only what subscribeAndRegister touches. */
function makeSubscription(unsubscribe: () => Promise<boolean> = vi.fn().mockResolvedValue(true)) {
  return {
    unsubscribe,
    toJSON: () => ({ endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "p1", auth: "a1" } }),
  } as unknown as PushSubscription
}

function makeRegistration(subscription: PushSubscription) {
  return {
    pushManager: {
      subscribe: vi.fn().mockResolvedValue(subscription),
    },
  } as unknown as ServiceWorkerRegistration
}

// subscribeAndRegister base64url-decodes the public key via atob, which jsdom
// provides but plain node doesn't — stub it so this runs in the node
// environment without pulling in jsdom.
if (typeof globalThis.atob !== "function") {
  globalThis.atob = (data: string) => Buffer.from(data, "base64").toString("binary")
}

describe("subscribeAndRegister", () => {
  it("returns the subscription and never calls unsubscribe on success", async () => {
    const unsubscribe = vi.fn().mockResolvedValue(true)
    const subscription = makeSubscription(unsubscribe)
    const registration = makeRegistration(subscription)
    const post = vi.fn().mockResolvedValue(undefined)

    const result = await subscribeAndRegister(registration, "AAAA", post)

    expect(result).toBe(subscription)
    expect(post).toHaveBeenCalledWith(subscription)
    expect(unsubscribe).not.toHaveBeenCalled()
  })

  it("rolls back the local subscription when registration (post) fails", async () => {
    const unsubscribe = vi.fn().mockResolvedValue(true)
    const subscription = makeSubscription(unsubscribe)
    const registration = makeRegistration(subscription)
    const registerError = new Error("Failed to register push subscription (500)")
    const post = vi.fn().mockRejectedValue(registerError)

    await expect(subscribeAndRegister(registration, "AAAA", post)).rejects.toThrow(registerError)

    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it("still surfaces the original registration error when unsubscribe() itself throws", async () => {
    const unsubscribe = vi.fn().mockRejectedValue(new Error("unsubscribe exploded"))
    const subscription = makeSubscription(unsubscribe)
    const registration = makeRegistration(subscription)
    const registerError = new Error("Failed to register push subscription (500)")
    const post = vi.fn().mockRejectedValue(registerError)
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})

    await expect(subscribeAndRegister(registration, "AAAA", post)).rejects.toThrow(registerError)

    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining("[push]"),
      expect.any(Error)
    )
    consoleError.mockRestore()
  })
})

/** Stubs just enough of window/navigator for pushApisSupported() to read true. */
function stubBrowserSupport(getRegistration: () => Promise<unknown>) {
  vi.stubGlobal("window", { PushManager: {} })
  vi.stubGlobal("navigator", { serviceWorker: { getRegistration } })
}

describe("revokePushSubscription", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it("does nothing when push isn't supported here", async () => {
    // No window/navigator stub — pushApisSupported() reads false in plain node.
    const fetchSpy = vi.fn()
    vi.stubGlobal("fetch", fetchSpy)

    await revokePushSubscription()

    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("unsubscribes locally and DELETEs the endpoint when a subscription exists", async () => {
    const unsubscribe = vi.fn().mockResolvedValue(true)
    const subscription = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", unsubscribe }
    const getSubscription = vi.fn().mockResolvedValue(subscription)
    stubBrowserSupport(() => Promise.resolve({ pushManager: { getSubscription } }))
    const fetchSpy = vi.fn().mockResolvedValue({ ok: true } as Response)
    vi.stubGlobal("fetch", fetchSpy)

    await revokePushSubscription()

    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/user/push-subscriptions",
      expect.objectContaining({
        method: "DELETE",
        body: JSON.stringify({ endpoint: "https://fcm.googleapis.com/fcm/send/abc" }),
      })
    )
  })

  it("does nothing when there's no existing subscription", async () => {
    const getSubscription = vi.fn().mockResolvedValue(null)
    stubBrowserSupport(() => Promise.resolve({ pushManager: { getSubscription } }))
    const fetchSpy = vi.fn()
    vi.stubGlobal("fetch", fetchSpy)

    await revokePushSubscription()

    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("never throws when the DELETE request fails", async () => {
    const unsubscribe = vi.fn().mockResolvedValue(true)
    const subscription = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", unsubscribe }
    const getSubscription = vi.fn().mockResolvedValue(subscription)
    stubBrowserSupport(() => Promise.resolve({ pushManager: { getSubscription } }))
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")))
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})

    await expect(revokePushSubscription()).resolves.toBeUndefined()

    expect(consoleError).toHaveBeenCalledWith(expect.stringContaining("[push]"), expect.any(Error))
    consoleError.mockRestore()
  })

  it("never throws when unsubscribe() itself fails", async () => {
    const unsubscribe = vi.fn().mockRejectedValue(new Error("unsubscribe exploded"))
    const subscription = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", unsubscribe }
    const getSubscription = vi.fn().mockResolvedValue(subscription)
    stubBrowserSupport(() => Promise.resolve({ pushManager: { getSubscription } }))
    const fetchSpy = vi.fn()
    vi.stubGlobal("fetch", fetchSpy)
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})

    await expect(revokePushSubscription()).resolves.toBeUndefined()

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(consoleError).toHaveBeenCalledWith(expect.stringContaining("[push]"), expect.any(Error))
    consoleError.mockRestore()
  })

  it("gives up after its timeout instead of hanging forever", async () => {
    vi.useFakeTimers()
    // A registration lookup that never resolves — simulates a hung browser API.
    stubBrowserSupport(() => new Promise(() => {}))
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})

    const pending = revokePushSubscription()
    await vi.advanceTimersByTimeAsync(3000)
    await expect(pending).resolves.toBeUndefined()

    expect(consoleError).toHaveBeenCalledWith(expect.stringContaining("[push]"), expect.any(Error))
    consoleError.mockRestore()
  })
})
