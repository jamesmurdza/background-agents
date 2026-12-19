import { describe, expect, it } from "vitest"
import { sandboxErrorDetails } from "./sandbox-error"
describe("safe sandbox diagnostics", () => {
  it("retains categories and HTTP/SDK codes without leaking error payloads", () => {
    const error = Object.assign(new Error("Connection timeout, Authorization: Bearer private-token"), { statusCode: 504, code: "ETIMEDOUT", response: { key: "private-key" } })
    const details = sandboxErrorDetails(error)
    expect(details).toMatchObject({ category: "timeout", statusCode: 504, code: "ETIMEDOUT" })
    expect(JSON.stringify(details)).not.toContain("private")
  })
  it("classifies plain Error failures rather than logging only their name", () => {
    expect(sandboxErrorDetails(new Error("No space left on device"))).toMatchObject({ name: "Error", category: "storage" })
    expect(sandboxErrorDetails(new Error("Prisma transaction failed"))).toMatchObject({ category: "database persistence" })
  })
})
