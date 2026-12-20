import { describe, expect, it } from "vitest"
import { sandboxStorageWarning } from "./sandbox-storage-warning"

function capacity(availableBytes: number, tmpAvailable = availableBytes) {
  return { filesystems: [
    { path: "/home/daytona", totalBytes: 1000, availableBytes, availableInodes: 100 },
    { path: "/tmp", totalBytes: 1000, availableBytes: tmpAvailable, availableInodes: 100 },
  ] }
}
describe("80% disk usage warning", () => {
  it.each([[201, false], [200, true], [100, true], [0, true]] as const)(
    "warns only at or above 80%% (%s bytes free)", (free, expected) => {
      expect(!!sandboxStorageWarning(capacity(free))).toBe(expected)
    },
  )
  it("uses the fullest filesystem instead of adding duplicate mount sizes", () => {
    expect(sandboxStorageWarning(capacity(900, 100))?.usedPercent).toBe(90)
    expect(sandboxStorageWarning(capacity(200))?.usedPercent).toBe(80)
  })
  it("clears the warning when capacity drops below the threshold", () => {
    expect(sandboxStorageWarning(capacity(100))).not.toBeNull()
    expect(sandboxStorageWarning(capacity(600))).toBeNull()
  })
  it("does not invent usage for missing or invalid statistics", () => {
    expect(sandboxStorageWarning(null)).toBeNull()
    expect(sandboxStorageWarning(capacity(Number.NaN))).toBeNull()
    expect(sandboxStorageWarning(capacity(-1))).toBeNull()
  })
})
