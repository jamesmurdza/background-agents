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
import { notify, requestBrowserNotificationPermission, NAVIGATE_TO_CHAT_EVENT } from "./notify"

/** Minimal Notification stub that records constructed instances. */
class NotificationMock {
  static permission: NotificationPermission = "granted"
  static instances: NotificationMock[] = []
  title: string
  options: NotificationOptions | undefined
  onclick: (() => void) | null = null
  close = vi.fn()

  constructor(title: string, options?: NotificationOptions) {
    this.title = title
    this.options = options
    NotificationMock.instances.push(this)
  }
}

let addToast: ReturnType<typeof vi.fn>

beforeEach(() => {
  NotificationMock.instances = []
  NotificationMock.permission = "granted"
  addToast = vi.fn()
  vi.mocked(useToastStore.getState).mockReturnValue({
    addToast,
  } as unknown as ReturnType<typeof useToastStore.getState>)
  vi.mocked(getElectronAPI).mockReturnValue(null)
})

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

describe("notify", () => {
  it("in Electron, shows a native notification and skips the web Notification and toast", () => {
    const showNotification = vi.fn()
    vi.mocked(getElectronAPI).mockReturnValue({
      showNotification,
    } as unknown as ReturnType<typeof getElectronAPI>)
    vi.stubGlobal("window", { Notification: NotificationMock, focus: vi.fn(), dispatchEvent: vi.fn() })
    vi.stubGlobal("Notification", NotificationMock)
    vi.stubGlobal("document", { visibilityState: "hidden" })

    notify({ title: "Agent finished", body: "done", chatId: "chat-1" })

    expect(showNotification).toHaveBeenCalledWith({ title: "Agent finished", body: "done", chatId: "chat-1" })
    expect(NotificationMock.instances).toHaveLength(0)
    expect(addToast).not.toHaveBeenCalled()
  })

  it("tab hidden + permission granted: shows a browser notification, no toast", () => {
    vi.stubGlobal("window", { Notification: NotificationMock, focus: vi.fn(), dispatchEvent: vi.fn() })
    vi.stubGlobal("Notification", NotificationMock)
    vi.stubGlobal("document", { visibilityState: "hidden" })

    notify({ title: "Agent finished", body: "done", chatId: "chat-1" })

    expect(NotificationMock.instances).toHaveLength(1)
    const instance = NotificationMock.instances[0]
    expect(instance.title).toBe("Agent finished")
    expect(instance.options).toEqual({ body: "done", tag: "chat-chat-1" })
    expect(addToast).not.toHaveBeenCalled()
  })

  it("tab visible + permission granted: shows a toast, no browser notification", () => {
    vi.stubGlobal("window", { Notification: NotificationMock, focus: vi.fn(), dispatchEvent: vi.fn() })
    vi.stubGlobal("Notification", NotificationMock)
    vi.stubGlobal("document", { visibilityState: "visible" })

    notify({ title: "Agent finished", body: "done", chatId: "chat-1" })

    expect(NotificationMock.instances).toHaveLength(0)
    expect(addToast).toHaveBeenCalledWith({ title: "Agent finished", body: "done", chatId: "chat-1" })
  })

  it.each(["default", "denied"] as const)(
    "permission %s while hidden: falls back to a toast",
    (permission) => {
      NotificationMock.permission = permission
      vi.stubGlobal("window", { Notification: NotificationMock, focus: vi.fn(), dispatchEvent: vi.fn() })
      vi.stubGlobal("Notification", NotificationMock)
      vi.stubGlobal("document", { visibilityState: "hidden" })

      notify({ title: "Agent finished", body: "done", chatId: "chat-1" })

      expect(NotificationMock.instances).toHaveLength(0)
      expect(addToast).toHaveBeenCalledWith({ title: "Agent finished", body: "done", chatId: "chat-1" })
    }
  )

  it("falls back to a toast when the Notification constructor throws", () => {
    class ThrowingNotification {
      static permission: NotificationPermission = "granted"
      constructor() {
        throw new Error("blocked")
      }
    }
    vi.stubGlobal("window", { Notification: ThrowingNotification, focus: vi.fn(), dispatchEvent: vi.fn() })
    vi.stubGlobal("Notification", ThrowingNotification)
    vi.stubGlobal("document", { visibilityState: "hidden" })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

    notify({ title: "Agent finished", body: "done", chatId: "chat-1" })

    expect(addToast).toHaveBeenCalledWith({ title: "Agent finished", body: "done", chatId: "chat-1" })
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it("onclick focuses the window, closes the notification, and dispatches NAVIGATE_TO_CHAT_EVENT", () => {
    const focus = vi.fn()
    const dispatchEvent = vi.fn()
    vi.stubGlobal("window", { Notification: NotificationMock, focus, dispatchEvent })
    vi.stubGlobal("Notification", NotificationMock)
    vi.stubGlobal("document", { visibilityState: "hidden" })

    notify({ title: "Agent finished", body: "done", chatId: "chat-42" })

    const instance = NotificationMock.instances[0]
    expect(instance.onclick).toBeTypeOf("function")
    instance.onclick?.()

    expect(focus).toHaveBeenCalledTimes(1)
    expect(instance.close).toHaveBeenCalledTimes(1)
    expect(dispatchEvent).toHaveBeenCalledTimes(1)
    const dispatched = dispatchEvent.mock.calls[0][0] as CustomEvent<{ chatId: string }>
    expect(dispatched.type).toBe(NAVIGATE_TO_CHAT_EVENT)
    expect(dispatched.detail).toEqual({ chatId: "chat-42" })
  })
})
