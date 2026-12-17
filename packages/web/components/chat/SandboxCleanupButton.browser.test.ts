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
  const result = await build({
    stdin: {
      resolveDir: root, loader: "tsx", contents: `
        import * as React from "react";
        import { createRoot } from "react-dom/client";
        import { SandboxCleanupButton } from "./packages/web/components/chat/SandboxCleanupButton";
        createRoot(document.getElementById("root")).render(
          <SandboxCleanupButton chatId="chat" sandboxId="sandbox" />
        );
      `,
    },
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

async function mount(readyToRetry = true, error?: string, htmlError = false) {
  let requests = 0
  const page = await browser.newPage()
  pages.push(page)
  await page.route("https://cleanup.test/**", async (route) => {
    if (route.request().method() === "POST") {
      requests += 1
      expect(route.request().url()).toBe("https://cleanup.test/api/chats/chat/sandbox/cleanup")
      expect(route.request().postDataJSON()).toEqual({ sandboxId: "sandbox" })
      if (htmlError) return route.fulfill({ status: 504, contentType: "text/html", body: "<html>Gateway timeout</html>" })
      return route.fulfill({
        status: error ? 409 : 200,
        json: error ? { error } : {
          readyToRetry, removedCaches: ["npm cache"], skippedCaches: [], failedCaches: [],
          after: { filesystems: [{ availableBytes: (readyToRetry ? 200 : 2) * 1024 ** 2 }] },
        },
      })
    }
    return route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' })
  })
  await page.goto("https://cleanup.test/")
  await page.addScriptTag({ content: bundle })
  return { page, requests: () => requests }
}

describe("explicit disk cleanup dialog", () => {
  it("explains cleanup before sending the request and reports verified free space", async () => {
    const { page, requests } = await mount()
    await page.getByRole("button", { name: "Free disk space", exact: true }).click()
    expect(await page.getByRole("dialog").textContent()).toContain("Your code, installed dependencies, credentials, and agent history are kept.")
    expect(requests()).toBe(0)
    await page.getByRole("button", { name: "Remove caches", exact: true }).click()
    await page.getByRole("status").waitFor()
    expect(await page.getByRole("status").textContent()).toContain("200 MiB free")
    expect(await page.getByRole("status").textContent()).toContain("enough free space to continue")
    expect(requests()).toBe(1)
    await page.getByRole("button", { name: "Back to chat", exact: true }).click()
    expect(await page.getByRole("dialog").count()).toBe(0)
  })
  it("does not launch an agent if cleanup leaves insufficient space", async () => {
    const { page, requests } = await mount(false)
    await page.getByRole("button", { name: "Free disk space", exact: true }).click()
    await page.getByRole("button", { name: "Remove caches", exact: true }).click()
    await page.getByRole("status").waitFor()
    expect(await page.getByRole("status").textContent()).toContain("still too low")
    expect(requests()).toBe(1)
  })
  it("keeps a failed cleanup retryable and displays the server explanation", async () => {
    const { page } = await mount(false, "The chat is busy")
    await page.getByRole("button", { name: "Free disk space", exact: true }).click()
    await page.getByRole("button", { name: "Remove caches", exact: true }).click()
    await page.getByRole("alert").waitFor()
    expect(await page.getByRole("alert").textContent()).toBe("The chat is busy")
    expect(await page.getByRole("button", { name: "Remove caches", exact: true }).isEnabled()).toBe(true)
  })
  it("shows an actionable timeout for HTML proxy errors", async () => {
    const { page } = await mount(false, undefined, true)
    await page.getByRole("button", { name: "Free disk space", exact: true }).click()
    await page.getByRole("button", { name: "Remove caches", exact: true }).click()
    await page.getByRole("alert").waitFor()
    expect(await page.getByRole("alert").textContent()).toBe("Cleanup timed out. Check usage before trying again.")
  })
  it("leaves caches alone when the user cancels", async () => {
    const { page, requests } = await mount()
    await page.getByRole("button", { name: "Free disk space", exact: true }).click()
    await page.getByRole("button", { name: "Cancel", exact: true }).click()
    expect(requests()).toBe(0)
  })
})
