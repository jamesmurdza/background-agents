import { randomUUID } from "node:crypto"
import type { Prisma } from "@prisma/client"

type MaintenanceKind = "cleanup" | "replace"
const stamp = (date: Date) => String(date.getTime()).padStart(13, "0")

/** The claim stores its server creation time; clients cannot PATCH this field. */
export function newMaintenanceLease(kind: MaintenanceKind): string {
  return `${kind}:v1:${stamp(new Date())}:${randomUUID()}`
}

export function expiredMaintenanceLease(kind: MaintenanceKind, before: Date): Prisma.ChatWhereInput {
  return { OR: [
    { queueDispatchId: { startsWith: `${kind}:v1:`, lt: `${kind}:v1:${stamp(before)}:` } },
    // Compatibility for leases written before the server timestamp existed.
    // updatedAt is server-managed; client lastActiveAt must never age a lease.
    { queueDispatchId: { startsWith: `${kind}:`, not: { startsWith: `${kind}:v1:` } }, updatedAt: { lt: before } },
  ] }
}
