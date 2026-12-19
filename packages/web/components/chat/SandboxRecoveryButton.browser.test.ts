import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"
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
  const result = await build({ stdin: { resolveDir: root, loader: "tsx", contents: `
    import * as React from "react";
    import { createRoot } from "react-dom/client";
    import { SandboxRecoveryButton } from "./packages/web/components/chat/SandboxRecoveryButton";
    window.reloads = 0;
    createRoot(document.getElementById("root")).render(<SandboxRecoveryButton chatId="chat" sandboxId="old" onReload={()=>{window.reloads++}} />);
  ` }, bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic",
    alias: { "@": `${root}/packages/web`, react: dirname(requireFromWeb.resolve("react/package.json")), "react-dom": dirname(requireFromWeb.resolve("react-dom/package.json")) } })
  bundle = result.outputFiles[0].text
  browser = await chromium.launch({ headless: true })
}, 60_000)
afterEach(async () => { await Promise.all(pages.splice(0).map((page) => page.close())) })
afterAll(async () => { await browser?.close() })
async function mount(recoverable: boolean | null, failed = false, storageError?: string, waitForAction?: Promise<void>, state = "error") {
  const actions: string[] = []
  const page = await browser.newPage()
  pages.push(page)
  await page.route("https://recovery.test/**", async (route) => {
    if (route.request().url().includes("/sandbox/recovery")) {
      if (failed) return route.fulfill({ status: 503, contentType: "text/html", body: "<html>Unavailable</html>" })
      if (route.request().method() === "GET") return route.fulfill({ json: { state, recoverable } })
      const body = route.request().postDataJSON()
      actions.push(body.action)
      await waitForAction
      if (body.action === "recover" && storageError) return route.fulfill({ status: 409, json: { error: storageError, code: "SANDBOX_STORAGE_ERROR" } })
      if (body.action === "replace") expect(body.confirmDataLoss).toBe(true)
      return route.fulfill({ json: body.action === "replace" ? { replaced: true } : { recovered: true } })
    }
    return route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' })
  })
  await page.goto("https://recovery.test/")
  await page.addScriptTag({ content: bundle })
  await page.getByRole("button", { name: "Check sandbox", exact: true }).click()
  await page.getByRole("button", { name: "Check again", exact: true }).waitFor()
  return { page, actions }
}
describe("recovery-first sandbox dialog", () => {
  it.each([null, false])("offers to start a stopped sandbox with recoverability %s", async (recoverable) => {
    const { page, actions } = await mount(recoverable, false, undefined, undefined, "stopped")
    await page.getByRole("status").waitFor()
    const recover = page.getByRole("button", { name: "Recover existing sandbox", exact: true })
    expect(await recover.count()).toBe(1)
    expect(await page.getByText("Daytona has not reported recoverability.", { exact: false }).count()).toBe(0)
    expect(await page.getByRole("button", { name: "Replace sandbox", exact: true }).count()).toBe(0)
    await recover.click()
    await page.getByText("The sandbox is ready and its capacity has been checked.", { exact: false }).waitFor()
    expect(actions).toEqual(["recover"])
  })
  it("offers recovery in place and never replaces a recoverable sandbox", async () => {
    const { page, actions } = await mount(true)
    await page.getByRole("button", { name: "Recover existing sandbox", exact: true }).waitFor()
    expect(await page.getByRole("dialog").textContent()).toContain("may restore a backup, so the newest writes are not guaranteed")
    expect(actions).toEqual([])
    expect(await page.getByRole("button", { name: "Replace sandbox", exact: true }).count()).toBe(0)
    await page.getByRole("button", { name: "Recover existing sandbox", exact: true }).click()
    await page.getByText("The sandbox is ready and its capacity has been checked.", { exact: false }).waitFor()
    expect(actions).toEqual(["recover"])
  })
  it.each(["recover", "replace"])("shows action-specific progress during %s", async (action) => {
    let release!: () => void
    const wait = new Promise<void>((resolve) => { release = resolve })
    const { page } = await mount(action === "recover", false, undefined, wait)
    if (action === "replace") await page.getByRole("checkbox").check()
    await page.getByRole("button", { name: action === "recover" ? "Recover existing sandbox" : "Replace sandbox", exact: true }).click()
    const active = page.getByRole("button", { name: action === "recover" ? "Recovering…" : "Replacing…", exact: true })
    await active.waitFor()
    expect(await active.isDisabled()).toBe(true)
    expect(await page.getByRole("button", { name: "Checking…", exact: true }).count()).toBe(0)
    release()
    if (action === "replace") await page.getByRole("dialog").waitFor({ state: "hidden" })
    else await page.getByText("The sandbox is ready", { exact: false }).waitFor()
  })
  it("shows the storage explanation when recovery succeeds but capacity remains low", async () => {
    const message = "Sandbox has too little free disk space. Free disk space or ask an admin to increase storage, then retry."
    const { page, actions } = await mount(true, false, message)
    await page.getByRole("button", { name: "Recover existing sandbox", exact: true }).click()
    await page.getByRole("alert").waitFor()
    expect(await page.getByRole("alert").textContent()).toBe(message)
    expect(await page.getByRole("button", { name: "Replace sandbox", exact: true }).count()).toBe(0)
    expect(actions).toEqual(["recover"])
  })
  it("makes support and backups the first choice, requiring acknowledgement for replacement", async () => {
    const { page, actions } = await mount(false)
    const replace = page.getByRole("button", { name: "Replace sandbox", exact: true })
    await replace.waitFor()
    expect(await replace.isDisabled()).toBe(true)
    expect(await page.getByRole("dialog").textContent()).toContain("existing backup first")
    expect(actions).toEqual([])
    await page.getByRole("checkbox").check()
    await replace.click()
    await page.getByRole("dialog").waitFor({ state: "hidden" })
    expect(actions).toEqual(["replace"])
    expect(await page.evaluate(() => Reflect.get(window, "reloads"))).toBe(1)
  })
  it.each([null, "unreachable"])("never offers replacement for unknown state: %s", async (state) => {
    const { page, actions } = await mount(null, state === "unreachable")
    if (state === "unreachable") await page.getByRole("alert").waitFor()
    else await page.getByRole("status").waitFor()
    expect(await page.getByRole("button", { name: "Replace sandbox", exact: true }).count()).toBe(0)
    expect(actions).toEqual([])
    expect(await page.getByRole("button", { name: "Recover existing sandbox", exact: true }).count()).toBe(0)
  })
})
