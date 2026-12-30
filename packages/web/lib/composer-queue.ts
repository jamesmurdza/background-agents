/** The persisted queue carries text, attachments, agent and model, but not Plan mode. */
export function queuedSendNotice({
  isRunning, isPaused, planMode, hasContent,
}: { isRunning: boolean; isPaused: boolean; planMode: boolean; hasContent: boolean }): string | undefined {
  if (!isRunning && !isPaused) return undefined
  if (planMode && hasContent) return "Plan mode can't be queued. Wait until the queue is clear, or turn off Plan mode to queue this message."
  return undefined
}
