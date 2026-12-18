import { expect, test } from "@playwright/test"
import { setDefaultAgentEliza, setupTestAuth } from "./helpers"

test("a draft chat can save Drive permissions before its first message", async ({ page, context }) => {
  await setupTestAuth(page, context)
  await setDefaultAgentEliza(page)
  await page.route("**/api/mcp/connect/*", (route) =>
    route.fulfill({ json: { connected: false } })
  )
  await page.route("**/api/mcp/connect/google-drive", (route) =>
    route.fulfill({ json: { connected: true, access: "full" } })
  )
  await page.route("**/api/chats/*/mcp-servers/google-drive", (route) =>
    route.fulfill({ json: { connected: true, serverId: "drive-connection" } })
  )
  await page.route("**/api/chats/*/messages", async (route) => {
    // Keep the test on draft materialization without starting a sandbox.
    if (route.request().method() === "POST") await route.fulfill({ status: 503 })
    else await route.continue()
  })

  await page.goto("/")
  const picker = page.getByRole("button", { name: /^MCP servers/ })
  await picker.click()
  await page.getByRole("option", { name: "Google Drive", exact: true }).click()
  await expect(page.getByRole("option", { name: "Google Drive, Connected" })).toBeVisible()
  await page.getByTitle("Google Drive settings", { exact: true }).click()

  const settings = page.getByRole("dialog", { name: "Google Drive settings" })
  const readOnly = settings.getByRole("radio", { name: /Read only/ })
  const readCreate = settings.getByRole("radio", { name: /Read \+ create/ })
  const fullAccess = settings.getByRole("radio", { name: /Full access/ })
  const createFiles = settings.getByRole("switch", { name: /^Create files/ })
  const rename = settings.getByRole("switch", { name: /^Rename/ })
  const download = settings.getByRole("switch", { name: /^Download files/ })
  const upload = settings.getByRole("switch", { name: /^Upload files/ })

  await expect(readCreate).toBeChecked()
  await expect(createFiles).toBeChecked()
  await expect(download).toBeChecked()
  await expect(upload).toBeChecked()
  await expect(rename).not.toBeChecked()
  await fullAccess.click()
  await expect(rename).toBeChecked()
  await rename.click()
  await expect(fullAccess).not.toBeChecked()
  await expect(rename).not.toBeChecked()
  await readOnly.click()
  await expect(createFiles).not.toBeChecked()
  await expect(download).toBeChecked()
  await expect(upload).not.toBeChecked()
  await download.click()
  await upload.click()

  await settings.getByLabel("Allowed folders").fill("https://drive.google.com/drive/folders/work\nteam")
  await settings.getByRole("button", { name: "Save" }).click()
  await expect(settings).toBeHidden()

  await picker.click()
  await page.getByTitle("Google Drive settings", { exact: true }).click()
  await expect(readOnly).not.toBeChecked()
  await expect(download).not.toBeChecked()
  await expect(upload).toBeChecked()
  await expect(settings.getByLabel("Allowed folders")).toHaveValue("work\nteam")
  await settings.getByRole("button", { name: "Cancel" }).click()

  const input = page.getByTestId("chat-input")
  await input.fill("Find the latest project plan")
  const attached = page.waitForRequest((request) =>
    request.method() === "POST" && /\/api\/chats\/[^/]+\/mcp-servers\/google-drive$/.test(request.url())
  )
  await input.press("Enter")
  expect((await attached).postDataJSON()).toEqual({
    toolPolicy: {
      allowedTools: ["search_files", "get_file", "read_file", "upload_file"],
      allowedFolderIds: ["work", "team"],
    },
  })
})
