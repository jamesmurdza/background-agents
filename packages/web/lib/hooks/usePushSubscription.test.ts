import { describe, it, expect, vi } from "vitest"
import { subscribeAndRegister } from "./usePushSubscription"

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
