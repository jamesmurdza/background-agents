"use client"

import { signOut, type SignOutParams, type SignOutResponse } from "next-auth/react"
import { revokePushSubscription } from "@/lib/hooks/usePushSubscription"

/**
 * Signs out, but first revokes this browser's web push subscription.
 *
 * The DELETE /api/user/push-subscriptions call revokePushSubscription() makes
 * needs the still-active session to identify the caller, so this has to run
 * before signOut() tears the session down — reversing the order would leave
 * the subscription behind, ready to notify about the signed-out account's
 * chats if someone else signs in on this browser (a shared-device privacy
 * leak).
 *
 * revokePushSubscription() never throws and is timeout-bound, so signOut()
 * still runs — exactly once — even if revoking fails or times out.
 */
export async function signOutAndRevokePush<R extends boolean = true>(
  options?: SignOutParams<R>
): Promise<R extends true ? undefined : SignOutResponse> {
  try {
    await revokePushSubscription()
  } catch (err) {
    // revokePushSubscription() is documented to never throw, but sign-out
    // must never be the thing that breaks if that contract slips.
    console.error("[push] revokePushSubscription() threw during sign-out", err)
  }
  return signOut(options)
}
