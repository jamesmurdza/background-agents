import { describe, it, expect, vi } from "vitest"

// snapshotBackgroundAgent only needs getSession from the SDK; stub it so we
// can control success/failure without spinning up a real sandbox.
vi.mock("@background-agents/sdk", () => ({
  getSession: vi.fn(),
  createSession: vi.fn(),
}))

import { getSession } from "@background-agents/sdk"
import { snapshotBackgroundAgent, type AgentSnapshot } from "./agent-session"

const sandbox = {} as import("@daytonaio/sdk").Sandbox

function runningSnapshot(overrides: Partial<AgentSnapshot> = {}): AgentSnapshot {
  return {
    status: "running",
    content: "partial output written before the read failed",
    toolCalls: [{ tool: "bash", status: "running" } as unknown as AgentSnapshot["toolCalls"][number]],
    contentBlocks: [],
    sessionId: "sess-1",
    ...overrides,
  }
}

describe("snapshotBackgroundAgent", () => {
  it("reports a confirmed sandbox failure while retaining the last readable output", async () => {
    vi.mocked(getSession).mockRejectedValueOnce(new Error("Cannot read output"))
    const broken = {
      state: "error", errorReason: "No space left on device",
      refreshData: async () => {},
    } as unknown as import("@daytonaio/sdk").Sandbox
    const previous = runningSnapshot()
    const snap = await snapshotBackgroundAgent(broken, "broken", { repoPath: "/repo" }, previous)
    expect(snap).toMatchObject({ status: "error", transientReadFailure: false, sandboxFailure: { kind: "unavailable" } })
    expect(snap.error).toContain("No space left on device")
    expect(snap.content).toBe(previous.content)
    expect(snap.sessionId).toBe(previous.sessionId)
  })

  it("uses disk evidence when the sandbox is running but output cannot be read", async () => {
    vi.mocked(getSession).mockRejectedValueOnce(new Error("Metadata could not be read"))
    const full = {
      state: "started", refreshData: async () => {},
      process: { executeCommand: async () => ({ exitCode: 0, result: "Filesystem Blocks Used Available Capacity Mounted on\n/root 5242880 5242880 0 100% /\n/tmp 5242880 5242880 0 100% /tmp\n\nSB-STORAGE-INODES\nFilesystem Inodes Used Available Capacity Mounted on\n/root 2000 0 1000 0% /\n/tmp 2000 0 1000 0% /tmp" }) },
    } as unknown as import("@daytonaio/sdk").Sandbox
    const snap = await snapshotBackgroundAgent(full, "full", { repoPath: "/repo" })
    expect(snap.sandboxFailure?.kind).toBe("disk-full")
    expect(snap.transientReadFailure).toBe(false)
  })

  it.each([true, false])("waits for execution exit after a successful end event (alive=%s)", async (alive) => {
    vi.mocked(getSession).mockResolvedValueOnce({
      getSnapshot: async () => ({ events: [{ type: "end" }], sessionId: "provider", cursor: "1", running: alive }),
    } as unknown as Awaited<ReturnType<typeof getSession>>)
    expect((await snapshotBackgroundAgent(sandbox, "finishing", { repoPath: "/repo" })).status)
      .toBe(alive ? "running" : "completed")
  })

  it("distinguishes a durably prepared launch from an unreadable legacy session", async () => {
    const preparedAt = new Date().toISOString()
    vi.mocked(getSession).mockResolvedValueOnce({
      getSnapshot: async () => ({ events: [], sessionId: null, cursor: "0", running: false, runPhase: "idle", launchPreparedAt: preparedAt }),
    } as unknown as Awaited<ReturnType<typeof getSession>>)
    const snap = await snapshotBackgroundAgent(sandbox, "prepared", { repoPath: "/repo" })
    expect(snap).toMatchObject({ status: "running", startupPending: true, startupPreparedAt: Date.parse(preparedAt) })
    expect(snap.transientReadFailure).not.toBe(true)
  })

  it("keeps an unstarted session pending while its job metadata is being written", async () => {
    vi.mocked(getSession).mockResolvedValueOnce({
      getSnapshot: async () => ({ events: [], sessionId: null, cursor: "0", running: false, runPhase: "idle" }),
    } as unknown as Awaited<ReturnType<typeof getSession>>)

    const snap = await snapshotBackgroundAgent(sandbox, "bg-starting", { repoPath: "/repo" })

    expect(snap.status).toBe("running")
    expect(snap.transientReadFailure).toBe(true)
  })

  it("preserves the previous snapshot's content when a read fails mid-turn, instead of wiping it", async () => {
    // Reproduces the bug: a transient failure reading/parsing the session
    // (sandbox blip, brief file-read race — notably possible right as the
    // agent process crashes) used to be reported as an empty, errored
    // snapshot. That fabricated emptiness then got streamed to the client and
    // persisted as the final message body, wiping a transcript that was
    // still on disk. It should instead fall back to the last known-good
    // snapshot and flag the failure so the caller can retry.
    vi.mocked(getSession).mockRejectedValueOnce(new Error("sandbox unreachable"))
    const previous = runningSnapshot()

    const snap = await snapshotBackgroundAgent(
      sandbox,
      "bg-1",
      { repoPath: "/repo" },
      previous
    )

    expect(snap.transientReadFailure).toBe(true)
    expect(snap.content).toBe(previous.content)
    expect(snap.toolCalls).toEqual(previous.toolCalls)
    expect(snap.status).toBe(previous.status)
  })

  it("falls back to an empty error snapshot (tagged transientReadFailure) when there is no previous snapshot to preserve", async () => {
    vi.mocked(getSession).mockRejectedValueOnce(new Error("ECONNRESET"))

    const snap = await snapshotBackgroundAgent(sandbox, "bg-1", { repoPath: "/repo" })

    expect(snap.transientReadFailure).toBe(true)
    expect(snap.status).toBe("error")
    expect(snap.content).toBe("")
  })
})
