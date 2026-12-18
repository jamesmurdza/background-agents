import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { build } from "esbuild"
import { chromium, type Browser, type Page } from "playwright"
import { fileURLToPath } from "node:url"
import { createRequire } from "node:module"
import { dirname } from "node:path"

let browser: Browser
let bundle: string
const pages: Page[] = []
const root = fileURLToPath(new URL("../../../../", import.meta.url))
const requireFromWeb = createRequire(new URL("../../package.json", import.meta.url))

beforeAll(async () => {
  const result = await build({
    stdin: { resolveDir: root, loader: "tsx", contents: `
      import * as React from "react";
      import { createRoot } from "react-dom/client";
      import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
      import { SandboxStorageWarning } from "./packages/web/components/chat/SandboxStorageWarning";
      const client = new QueryClient({defaultOptions:{queries:{refetchOnWindowFocus:false}}});
      window.client = client;
      window.actions = { stop: 0, resources: 0 };
      window.refreshStorage = () => client.invalidateQueries({ queryKey: ["sandbox", "storage"] });
      function App() {
        const [status, setStatus] = React.useState(window.initial.status ?? "ready");
        window.setStatus = setStatus;
        return <QueryClientProvider client={client}>
          <SandboxStorageWarning chat={{id:"chat",status}} sandboxId="sandbox" isAdmin={window.initial.isAdmin}
            onStopAgent={()=>{window.actions.stop++}} onOpenResources={()=>{window.actions.resources++}} />
        </QueryClientProvider>;
      }
      createRoot(document.getElementById("root")).render(<App />);
    ` },
    bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic",
    alias: {
      "@": `${root}/packages/web`,
      react: dirname(requireFromWeb.resolve("react/package.json")),
      "react-dom": dirname(requireFromWeb.resolve("react-dom/package.json")),
    },
  })
  bundle = result.outputFiles[0].text
  browser = await chromium.launch({ headless: true })
}, 60_000)
afterEach(async () => { await Promise.all(pages.splice(0).map((page) => page.close())) })
afterAll(async () => { await browser?.close() })

function capacity(usedPercent: number) {
  return { filesystems: ["/home/daytona", "/tmp"].map((path) => ({
    path, totalBytes: 1000 * 1024 ** 2, availableBytes: (100 - usedPercent) * 10 * 1024 ** 2, availableInodes: 10000,
  })) }
}

async function mount(usedPercent = 80, options: { status?: string; isAdmin?: boolean; probeError?: boolean } = {}) {
  let percent = usedPercent
  let probeError = options.probeError
  let probes = 0
  let cleanups = 0
  const page = await browser.newPage()
  pages.push(page)
  await page.clock.install()
  await page.route("https://storage.test/**", async (route) => {
    if (route.request().url().includes("/sandbox/storage?")) {
      probes++
      return route.fulfill(probeError
        ? { status: 503, json: { error: "Unavailable" } }
        : { json: { sandboxId: "sandbox", capacity: capacity(percent) } })
    }
    if (route.request().url().endsWith("/sandbox/cleanup")) {
      cleanups++
      percent = 20
      return route.fulfill({ json: {
        after: capacity(percent), readyToRetry: true,
        removedCaches: ["npm cache"], skippedCaches: [], failedCaches: [],
      } })
    }
    return route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' })
  })
  await page.goto("https://storage.test/")
  await page.evaluate((initial) => Object.assign(window, { initial }), options)
  await page.addScriptTag({ content: bundle })
  if (options.status !== "error") {
    await vi.waitFor(() => expect(probes).toBeGreaterThan(0))
    await page.waitForFunction(() => Reflect.get(window, "client").getQueryState(["sandbox", "storage", "chat", "sandbox"])?.fetchStatus === "idle")
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  }
  return { page, probes: () => probes, cleanups: () => cleanups, failProbe: () => { probeError = true }, setUsage: (value: number) => { percent = value } }
}

describe("proactive sandbox storage warning", () => {
  it.each([79, 80, 90])("warns at the correct threshold (%s%% used)", async (percent) => {
    const { page } = await mount(percent)
    expect(await page.getByTestId("sandbox-storage-warning").count()).toBe(percent >= 80 ? 1 : 0)
    if (percent >= 80) expect(await page.getByTestId("sandbox-storage-warning").textContent()).toContain(`${percent}% full`)
  })
  it("offers admin resources and explicit cleanup without automatically mutating the sandbox", async () => {
    const { page, cleanups } = await mount(80, { isAdmin: true })
    await page.getByRole("button", { name: "Increase resources", exact: true }).click()
    expect(await page.evaluate(() => Reflect.get(window, "actions").resources)).toBe(1)
    expect(cleanups()).toBe(0)
    await page.getByRole("button", { name: "Free disk space", exact: true }).click()
    expect(cleanups()).toBe(0)
    await page.getByRole("button", { name: "Remove caches", exact: true }).click()
    await page.getByRole("status").filter({ hasText: "Caches removed." }).waitFor()
    // The result stays readable even after cleanup takes usage below 80%.
    expect(await page.getByRole("dialog").count()).toBe(1)
    await page.getByRole("button", { name: "Back to chat", exact: true }).click()
    await vi.waitFor(async () => expect(await page.getByTestId("sandbox-storage-warning").count()).toBe(0))
    expect(cleanups()).toBe(1)
  })
  it("requires stopping a running agent before cleanup or resize", async () => {
    const { page, cleanups } = await mount(80, { status: "running", isAdmin: true })
    expect(await page.getByRole("button", { name: "Free disk space", exact: true }).isDisabled()).toBe(true)
    expect(await page.getByRole("button", { name: "Increase resources", exact: true }).isDisabled()).toBe(true)
    await page.getByRole("button", { name: "Stop agent", exact: true }).click()
    expect(await page.evaluate(() => Reflect.get(window, "actions").stop)).toBe(1)
    expect(cleanups()).toBe(0)
  })
  it("offers non-admins cleanup and explains who can increase storage", async () => {
    const { page } = await mount()
    expect(await page.getByRole("button", { name: "Increase resources", exact: true }).count()).toBe(0)
    expect(await page.getByTestId("sandbox-storage-warning").textContent()).toContain("An admin can increase storage")
  })
  it("does not present failed probes as high disk usage", async () => {
    const { page } = await mount(80, { probeError: true })
    expect(await page.getByTestId("sandbox-storage-warning").count()).toBe(0)
  })
  it("polls visible chats but pauses while the tab is hidden", async () => {
    const { page, probes } = await mount(80, { status: "running" })
    await page.clock.fastForward(31_000)
    await vi.waitFor(() => expect(probes()).toBe(2))
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" })
      window.dispatchEvent(new Event("visibilitychange"))
    })
    await page.clock.fastForward(61_000)
    expect(probes()).toBe(2)
  })
  it("does not keep polling an idle sandbox", async () => {
    const { page, probes } = await mount()
    await page.clock.fastForward(91_000)
    expect(probes()).toBe(1)
  })
  it("pauses usage checks while the cleanup dialog is open", async () => {
    const { page, probes } = await mount()
    await page.getByRole("button", { name: "Free disk space", exact: true }).click()
    // Even a status update while the dialog is open must not restart polling.
    await page.evaluate(() => Reflect.get(window, "setStatus")("running"))
    await page.clock.fastForward(61_000)
    expect(probes()).toBe(1)
  })
  it("retains last known high usage if a refresh fails", async () => {
    const { page, failProbe } = await mount(90)
    failProbe()
    await page.getByRole("button", { name: "Refresh usage", exact: true }).click()
    await page.getByText("Could not refresh usage.", { exact: false }).waitFor()
    expect(await page.getByTestId("sandbox-storage-warning").textContent()).toContain("90% full")
  })
  it("checks stale idle usage on focus even when the app default disables it", async () => {
    const { page, probes } = await mount(90)
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" })
      window.dispatchEvent(new Event("visibilitychange"))
    })
    await page.clock.fastForward(31_000)
    expect(probes()).toBe(1)
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" })
      window.dispatchEvent(new Event("visibilitychange"))
    })
    await vi.waitFor(() => expect(probes()).toBe(2))
  })
  it("clears the warning after a manual usage refresh", async () => {
    const { page, setUsage } = await mount(90)
    setUsage(20)
    await page.getByRole("button", { name: "Refresh usage", exact: true }).click()
    await vi.waitFor(async () => expect(await page.getByTestId("sandbox-storage-warning").count()).toBe(0))
  })
  it("leaves error-state chats to the existing failure recovery banner", async () => {
    const { page, probes } = await mount(80, { status: "error" })
    await page.clock.fastForward(31_000)
    expect(probes()).toBe(0)
    expect(await page.getByTestId("sandbox-storage-warning").count()).toBe(0)
  })
})
