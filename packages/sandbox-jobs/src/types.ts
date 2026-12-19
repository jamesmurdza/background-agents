/**
 * Public contract for running a long-lived shell process in a sandbox and
 * observing it from a *cold* caller.
 *
 * The design rests on one property: a long command in a sandbox must be
 * observable by a caller that started it, went away, and came back later (a
 * serverless function, a restarted server, a different process). So nothing is
 * held in memory between calls. Everything needed to reconnect is either:
 *   - the serializable {@link JobHandle} (round-trips through JSON), or
 *   - the integer byte `cursor` the caller threads back in, or
 *   - the job id alone, via {@link SandboxJobs.attach}.
 *
 * State lives in the sandbox filesystem (one directory per job), never in this
 * process. See {@link SandboxJobs} for the file layout.
 */

/**
 * Fully serializable pointer to a job. This is the ONLY thing (besides a byte
 * cursor) a cold caller needs to read, poll, or cancel a running job.
 */
export interface JobHandle {
  /** Unique attempt id (generated unless the caller supplied a stable id). */
  readonly jobId: string
  /** Job directory in the sandbox: `<root>/<jobId>`. */
  readonly dir: string
  /** Combined stdout+stderr log file, byte-exact, append-only. */
  readonly outputFile: string
  /** Exit-code sentinel file; exists ONLY once the process has finished. */
  readonly exitFile: string
  /**
   * Process-group id of the detached job (== leader pid, thanks to `setsid`).
   * Used with the cgroup for liveness checks and scoped cancellation.
   */
  readonly pgid: number
  /**
   * Absolute path to the job's own cgroup-v2 directory. Killing this cgroup is
   * the primary cancellation mechanism: it reaps EVERY descendant, including a
   * child that called `setsid()` and so escaped {@link pgid} (e.g. a daemonized
   * MCP server) — which a process-group kill cannot. Requires cgroup-v2 and the
   * privilege to `mkdir` under `/sys/fs/cgroup` (provided by the sandbox image).
   */
  readonly cgroup: string
  /**
   * Optional descriptive process name, retained in metadata for compatibility.
   * Cancellation targets the owned process group/cgroup, never a global name.
   */
  readonly processName?: string
}

/** Lifecycle state of a job, derived from the filesystem on each poll. */
export type JobState =
  /** Command execution is active or unconfirmed; cancellation checks all descendants. */
  | "running"
  /** Command completion is confirmed; background services may remain alive. */
  | "exited"
  /**
   * The process group is gone but no exit file was ever written — the wrapper
   * was killed before it could record `$?` (SIGKILL, OOM, sandbox reaping).
   * This is the one case a real exit code can't cover, so we detect it by
   * liveness instead.
   */
  | "crashed"

export interface JobStatus {
  readonly state: JobState
  /** The real `$?`, present iff `state === "exited"`; otherwise null. */
  readonly exitCode: number | null
  /** Command liveness (`state === "running"`), not background-service liveness. */
  readonly alive: boolean
}

/**
 * Result of a single read. Always carries status, so one round trip answers
 * both "what's new?" and "is it done?".
 */
export interface JobRead {
  /**
   * New output bytes since `cursor`, truncated to the last complete line. A
   * trailing partial line is intentionally NOT included (and the cursor does
   * not advance past it), so the next read picks it up whole. Because the
   * cursor only ever lands on a newline, it never splits a multi-byte UTF-8
   * character.
   */
  readonly raw: string
  /** Next byte offset to pass to the following read. */
  readonly cursor: number
  /**
   * Bytes actually transferred from the sandbox for this read (including any
   * trailing partial line). Exposes the O(n) cost of incremental reads.
   */
  readonly bytesFetched: number
  readonly status: JobStatus
}

export interface StartJobOptions {
  /** Stable attempt id. Retrying it reattaches; an aborted id cannot launch. */
  readonly jobId?: string
  /** Shell command line to run (its stdout+stderr are captured combined). */
  readonly command: string
  /** Working directory to run the command in. */
  readonly cwd?: string
  /** Environment variables exported before the command runs. */
  readonly env?: Record<string, string>
  /**
   * Optional descriptive process name retained in job metadata.
   */
  readonly processName?: string
  /**
   * Parent directory for the job directory. One subdirectory is created per
   * job. Defaults to `/tmp/sandbox-jobs`.
   */
  readonly root?: string
  /**
   * Hard wall-clock limit for the command (seconds). Implemented with
   * coreutils `timeout`, so on expiry the job exits with code 124 — a real,
   * observable exit code, not a guess. Default: unlimited.
   */
  readonly timeoutSeconds?: number
  /**
   * Text fed to the command's standard input. It is uploaded as a file into
   * the job directory, never placed on the command line, so it is not bound
   * by the kernel's 128 KiB single-argument limit (`MAX_ARG_STRLEN`). Its
   * hash is part of the attempt identity: retrying a job id with different
   * stdin is rejected like a different command. Without this option the
   * command's stdin is `/dev/null`. Only honored when
   * {@link SandboxJobs.supportsStdin} is true.
   */
  readonly stdin?: string
}

/**
 * A handle to run and observe long-lived shell processes in a single sandbox.
 *
 * File layout, one directory per job:
 * ```
 * <root>/<jobId>/
 *   meta.json     { jobId, pgid, processName, outputFile, exitFile, dir, createdAt, version }
 *   output.log    combined stdout+stderr, byte-exact, append-only
 *   exit          integer $?, also written after confirmed cancellation
 *   command-exit  wrapper-only foreground exit code (atomic publication)
 *   cancelling    retain full descendant liveness during explicit cancellation
 *   stdin         the command's standard input, when `StartJobOptions.stdin` is set
 * ```
 */
export interface SandboxJobs {
  /**
   * Whether `start` honors {@link StartJobOptions.stdin}. Callers must check
   * this before relying on it: an implementation without stdin support would
   * otherwise run the command with no input at all.
   */
  readonly supportsStdin?: boolean
  /** Launch a detached command; returns a serializable handle immediately. */
  start(opts: StartJobOptions): Promise<JobHandle>
  /**
   * Read output produced after `cursor` (default 0 = from the beginning) and
   * report status, in a single round trip. Cold-start safe.
   */
  read(handle: JobHandle, cursor?: number): Promise<JobRead>
  /** Report job status without reading output. Cold-start safe. */
  status(handle: JobHandle): Promise<JobStatus>
  /**
   * Terminate the job and all its descendants. Sends SIGTERM first (graceful
   * shutdown — gives the process a chance to persist state), then after a
   * 500ms wait kills the job cgroup (reaping even children that escaped the
   * process group via setsid), with SIGKILL to the same process group as a
   * fallback. Resolves only after liveness checks confirm termination; rejects
   * on command/verification failure. The cgroup is removed when empty.
   */
  // writeMetadata:false is for already-launched jobs on full disks. It does
  // not fence future launches; callers must hold exclusive execution ownership.
  cancel(handle: JobHandle, options?: { writeMetadata?: boolean }): Promise<void>
  /** Fence a known attempt against late launch, then confirm any job stopped.
   * Safe even if start never happened or its response was lost. */
  abort(jobId: string, root?: string): Promise<void>
  /** Whether the durable no-future-launch fence exists. A launched job must
   * still be checked/cancelled before treating it as stopped. */
  isAborted(jobId: string, root?: string): Promise<boolean>
  /**
   * Rebuild a handle from just the job id, by reading its `meta.json`. Use when
   * a cold caller persisted only the id. Returns null if the job dir is absent
   * absent. Malformed/unreadable metadata or transport failure rejects; it is
   * not proof that no process exists.
   */
  attach(jobId: string, root?: string): Promise<JobHandle | null>
}
