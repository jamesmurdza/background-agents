import { describe, it, expect, vi, beforeEach } from "vitest"

const { revokePushSubscription, signOut } = vi.hoisted(() => ({
  revokePushSubscription: vi.fn().mockResolvedValue(undefined),
  signOut: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("@/lib/hooks/usePushSubscription", () => ({ revokePushSubscription }))
vi.mock("next-auth/react", () => ({ signOut }))

import { signOutAndRevokePush } from "./sign-out"

beforeEach(() => {
  vi.clearAllMocks()
})

describe("signOutAndRevokePush", () => {
  it("revokes the push subscription before signing out", async () => {
    const order: string[] = []
    revokePushSubscription.mockImplementation(async () => {
      order.push("revoke")
    })
    signOut.mockImplementation(async () => {
      order.push("signOut")
    })

    await signOutAndRevokePush()

    expect(order).toEqual(["revoke", "signOut"])
    expect(signOut).toHaveBeenCalledTimes(1)
  })

  it("forwards its options to signOut", async () => {
    await signOutAndRevokePush({ callbackUrl: "/" })
    expect(signOut).toHaveBeenCalledWith({ callbackUrl: "/" })
  })

  it("still calls signOut exactly once when revoking fails", async () => {
    revokePushSubscription.mockRejectedValue(new Error("should never happen, but just in case"))
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})

    // revokePushSubscription() is documented to never throw, but sign-out
    // must run regardless if that contract ever slips.
    await signOutAndRevokePush()

    expect(signOut).toHaveBeenCalledTimes(1)
    consoleError.mockRestore()
  })
})
