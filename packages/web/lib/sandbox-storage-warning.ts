import type { SandboxStorageCapacity } from "./sandbox-storage"

export const STORAGE_WARNING_RATIO = 0.8
export const STORAGE_POLL_INTERVAL_MS = 30_000

/** Warn on the fullest monitored filesystem; do not sum duplicate mounts. */
export function sandboxStorageWarning(capacity: SandboxStorageCapacity | null | undefined) {
  if (!capacity) return null
  const fullest = capacity.filesystems.reduce<{ ratio: number; availableBytes: number } | null>((previous, fs) => {
    if (!Number.isFinite(fs.totalBytes) || fs.totalBytes <= 0 ||
        !Number.isFinite(fs.availableBytes) || fs.availableBytes < 0 || fs.availableBytes > fs.totalBytes) return previous
    const ratio = (fs.totalBytes - fs.availableBytes) / fs.totalBytes
    return !previous || ratio > previous.ratio ? { ratio, availableBytes: fs.availableBytes } : previous
  }, null)
  return fullest && fullest.ratio >= STORAGE_WARNING_RATIO
    ? { usedPercent: Math.round(fullest.ratio * 100), availableMiB: Math.floor(fullest.availableBytes / 1024 ** 2) }
    : null
}
