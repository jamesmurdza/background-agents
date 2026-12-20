import type { Chat } from "./types"
import { readFailureMarker } from "./turn-failure-marker"
import { GITHUB_REPO_URL } from "./bonus-credits"
import { TURN_SECRETS_UNAVAILABLE_MESSAGE } from "./secrets-failure"

export function unsupportedModelFailure(reason: string | undefined): string | undefined {
  if (reason && /\bmodel\b(?:\s+['"]?[\w./:-]+['"]?)?\s+(?:is\s+)?not\s+supported\b|unsupported\s+model/i.test(reason)) {
    return "This model is not supported in this session. Choose another model before retrying."
  }
}

/** Reaching the time limit is normal, so it isn't worded or shown as an error.
 * Takes the saved reason, or the cron's "Agent stopped: …" row for it. */
export function timeLimitMessage(text: string | undefined): string | undefined {
  const minutes = text?.match(/^(?:Agent stopped: )?Run exceeded (\d+) minute limit$/)?.[1]
  if (minutes) return `The agent reached the ${minutes}-minute limit.`
}

export function latestFailedAssistant(chat: Chat) {
  if (chat.status !== "error" || chat.pendingSend || chat.stopPending ||
      chat.backgroundSessionId || chat.activeAssistantMessageId) return
  let message = chat.messages.at(-1)
  if (message?.role !== "assistant") return
  if (message.isError || message.messageType === "error") {
    // Cron appends a separate notice after this exact assistant. Never scan
    // arbitrary history: an older failed turn must not explain a newer one.
    const previous = chat.messages.at(-2)
    if (previous?.role !== "assistant" || message.id !== `${previous.id}:error`) return
    message = previous
  }
  if (message.isError || message.messageType === "error") return
  const marker = readFailureMarker(message.metadata?.turnFinalization, message.id)
  if (marker?.executionStopped) return message
}

/** Read only the latest confirmed failed turn, never an older failure or a
 * still-running execution. Never show the process output a crash attaches. */
export function persistedProviderFailure(chat: Chat): string | undefined {
  const message = latestFailedAssistant(chat)
  const marker = message?.metadata?.turnFinalization
  if (!marker) return
  if (/ProviderHeaderTimeoutError|provider response headers timed out/i.test(marker.reason)) {
    return "The model provider did not respond in time. Try again, or choose another model before retrying."
  }
  const unsupported = unsupportedModelFailure(marker.reason)
  if (unsupported) return unsupported
  if (/ProviderModelNotFoundError|model[^\n]*(?:not found|not available|unavailable)/i.test(marker.reason)) {
    return "This model is no longer available. Choose another model before retrying."
  }
  // The SDK already wrote a user-facing message; a crash appends its process
  // output after a blank line.
  return marker.reason.split("\n\n")[0]
}

/** Count consecutive persisted secure-proxy failures, ignoring separate notices. */
export function persistedSecretsFailureCount(chat: Chat): number {
  let count = 0
  for (let index = chat.messages.length - 1; index >= 0; index--) {
    const message = chat.messages[index]
    if (message.inherited) break
    if (message.role !== "assistant" || message.isError ||
        message.messageType === "error" || message.messageType === "git-operation") continue
    const failure = readFailureMarker(message.metadata?.turnFinalization, message.id)
    if (!failure?.executionStopped || failure.reason !== TURN_SECRETS_UNAVAILABLE_MESSAGE) break
    count++
  }
  return count
}

/**
 * A prefilled GitHub issue for a send refused because its secrets couldn't be
 * set up and a retry didn't help — usually a Daytona API key that can't
 * manage secrets. Issues are public, so it carries only the chat id and time.
 */
export function secretsReportUrl(chatId: string, now: Date = new Date()): string {
  const params = new URLSearchParams({
    template: "bug_report.md",
    title: "[Chat] Secure key proxy setup keeps failing",
    body: [
      "**Describe the bug**",
      "Sending a message fails with \"Couldn't set up the secure key proxy for this sandbox\", and retrying didn't fix it.",
      "",
      `Chat ID: ${chatId}`,
      `Time: ${now.toISOString()}`,
    ].join("\n"),
  })
  return `${GITHUB_REPO_URL}/issues/new?${params.toString()}`
}


/** Codes select controls for new failures. Text supports older saved history only. */
export function isSandboxStorageFailure(reason: string | undefined, code?: string): boolean {
  if (code !== undefined) return code === "SANDBOX_STORAGE_LOW" || code === "SANDBOX_STORAGE_UNKNOWN"
  return !!reason && /sandbox disk is full|sandbox has too little free disk space|could not verify sandbox disk capacity|no space left on device/i.test(reason)
}


/** Selects UI controls only; server state checks decide whether recovery is safe. */
export function isSandboxRecoveryFailure(reason: string | undefined, code?: string): boolean {
  if (code !== undefined) return isSandboxStorageFailure(undefined, code) ||
    code === "SANDBOX_UNAVAILABLE" || code === "SANDBOX_RECOVERY_REQUIRED" || code === "SANDBOX_UNRECOVERABLE"
  // Missing sandboxes are recreated through Retry, never the recovery dialog.
  if (reason && /\bsandbox (?:no longer exists|not found)\b/i.test(reason)) return false
  if (isSandboxStorageFailure(reason)) return true
  return !!reason && /\bsandbox (?:is no longer running|failed to start|start timed out|is in an? (?:unrecoverable )?error state)\b|\b(?:failed|could not|unable) to (?:start|recover|create) (?:the )?sandbox\b/i.test(reason)
}
