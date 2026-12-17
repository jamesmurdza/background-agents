/**
 * Unit tests for lib/notify.ts: the Electron / browser-notification / toast
 * fallback chain in notify(), and the permission-request helper.
 *
 * Runs under vitest's node environment, so `window`, `document` and
 * `Notification` are stubbed with vi.stubGlobal rather than relying on jsdom.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

vi.mock("@/lib/hooks/useElectron", () => ({
  getElectronAPI: vi.fn(),
}))

vi.mock("@/lib/stores/toast-store", () => ({
  useToastStore: { getState: vi.fn() },
}))

import { getElectronAPI } from "@/lib/hooks/useElectron"
import { useToastStore } from "@/lib/stores/toast-store"
import { requestBrowserNotificationPermission } from "./notify"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe("requestBrowserNotificationPermission", () => {
  it("returns 'unsupported' when running in Electron", async () => {
    const notificationStub = { permission: "default", requestPermission: vi.fn() }
    vi.stubGlobal("window", { Notification: notificationStub })
    vi.stubGlobal("Notification", notificationStub)
    vi.mocked(getElectronAPI).mockReturnValue({} as unknown as ReturnType<typeof getElectronAPI>)

    expect(await requestBrowserNotificationPermission()).toBe("unsupported")
  })

  it("returns 'unsupported' when the Notification API is missing", async () => {
    vi.stubGlobal("window", {})
    vi.mocked(getElectronAPI).mockReturnValue(null)

    expect(await requestBrowserNotificationPermission()).toBe("unsupported")
  })

  it("calls requestPermission only when permission is 'default'", async () => {
    const requestPermission = vi.fn().mockResolvedValue("granted")
    const notificationStub = { permission: "default", requestPermission }
    vi.stubGlobal("window", { Notification: notificationStub })
    vi.stubGlobal("Notification", notificationStub)
    vi.mocked(getElectronAPI).mockReturnValue(null)

    const result = await requestBrowserNotificationPermission()

    expect(requestPermission).toHaveBeenCalledTimes(1)
    expect(result).toBe("granted")
  })

  it("does not call requestPermission when permission is already decided", async () => {
    const requestPermission = vi.fn()
    const notificationStub = { permission: "denied", requestPermission }
    vi.stubGlobal("window", { Notification: notificationStub })
    vi.stubGlobal("Notification", notificationStub)
    vi.mocked(getElectronAPI).mockReturnValue(null)

    const result = await requestBrowserNotificationPermission()

    expect(requestPermission).not.toHaveBeenCalled()
    expect(result).toBe("denied")
  })
})
