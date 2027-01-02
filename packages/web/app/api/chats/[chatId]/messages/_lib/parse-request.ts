import { NextRequest } from "next/server"
import { badRequest } from "@/lib/db/api-helpers"
import type { MessagePayload } from "./types"

export interface ParsedMessageRequest {
  payload: MessagePayload
  files: File[]
}

/**
 * Read a POST body that may carry attachments: multipart/form-data with
 * `payload` + `file-*` parts, or plain application/json.
 */
export async function readPayloadAndFiles(
  req: NextRequest
): Promise<{ payload: unknown; files: File[] } | Response> {
  const contentType = req.headers.get("content-type") ?? ""
  if (!contentType.includes("multipart/form-data")) return { payload: await req.json(), files: [] }

  const formData = await req.formData()
  const payloadJson = formData.get("payload")
  if (typeof payloadJson !== "string") return badRequest("Missing payload")
  const files: File[] = []
  for (const [key, value] of formData.entries()) {
    if (key.startsWith("file-") && value instanceof File) files.push(value)
  }
  try {
    return { payload: JSON.parse(payloadJson), files }
  } catch {
    return badRequest("Invalid payload JSON")
  }
}

/**
 * Parse the POST body and validate the required fields. Returns the parsed
 * payload and any attached files, or a `Response` (400) describing the
 * validation error.
 */
export async function parseMessageRequest(
  req: NextRequest
): Promise<ParsedMessageRequest | Response> {
  const body = await readPayloadAndFiles(req)
  if (body instanceof Response) return body
  const { files } = body
  const payload = body.payload as MessagePayload

  // An attachment alone is a message: the composer can send just a file.
  const hasPrompt = typeof payload.message === "string" && (payload.message !== "" || files.length > 0)
  if (
    !hasPrompt ||
    !payload.agent ||
    !payload.model ||
    !payload.userMessageId ||
    !payload.assistantMessageId
  ) {
    return badRequest("Missing required fields")
  }

  return { payload, files }
}
