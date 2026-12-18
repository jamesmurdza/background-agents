import { z } from "zod"

export const DRIVE_TRANSFER_TTL_SECONDS = 300
// Leave room below the hosted web app's request body limit.
export const DRIVE_MAX_UPLOAD_BYTES = 4 * 1024 * 1024
export const DRIVE_MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024

export const driveDownloadSchema = z.object({
  fileId: z.string().min(1),
  exportMimeType: z.string().regex(/^[\w.+-]+\/[\w.+-]+$/).optional()
    .describe("Export format for Google Docs, Sheets or Slides; defaults to PDF"),
})

export const driveUploadSchema = z.object({
  name: z.string().min(1).max(255),
  mimeType: z.string().regex(/^[\w.+-]+\/[\w.+-]+$/)
    .refine((value) => !value.startsWith("application/vnd.google-apps."),
      "Use the original file's MIME type; upload_file does not convert to Google formats")
    .default("application/octet-stream"),
  parentId: z.string().min(1).optional()
    .describe("Destination folder; defaults to the single allowed folder or My Drive"),
})

export const driveTransferSchema = z.discriminatedUnion("operation", [
  driveDownloadSchema.extend({ operation: z.literal("download") }),
  driveUploadSchema.extend({ operation: z.literal("upload") }),
])

export type GoogleDriveTransfer = z.infer<typeof driveTransferSchema>
