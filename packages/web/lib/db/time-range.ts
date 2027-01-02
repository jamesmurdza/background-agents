/**
 * Shared time-range helpers for admin analytics routes.
 *
 * Centralizes the `range` query-param vocabulary and its mapping to a day count
 * / Postgres interval literal so the admin routes (stats, top-users, ...) don't
 * each re-implement the same switch — and can't drift in how a given range is
 * interpreted.
 */

import type { Prisma } from "@prisma/client"
import { prisma } from "./prisma"

/** Bounded ranges that map to a concrete day count. */
export type FiniteTimeRange = "24h" | "7d" | "30d"
/** All accepted range values, including the unbounded "all". */
export type TimeRange = FiniteTimeRange | "all"

const RANGE_TO_DAYS: Record<FiniteTimeRange, number> = {
  "24h": 1,
  "7d": 7,
  "30d": 30,
}

/** Number of days covered by a bounded range. */
export function getRangeDays(range: FiniteTimeRange): number {
  return RANGE_TO_DAYS[range]
}

/**
 * Postgres interval literal for a bounded range (e.g. "7 days"), suitable for
 * `NOW() - ${interval}::interval` in a raw query.
 */
export function getRangeInterval(range: FiniteTimeRange): string {
  return `${RANGE_TO_DAYS[range]} days`
}

/**
 * Parses a `range` query param into a bounded range, falling back when the
 * value is missing or unrecognized (or is the unbounded "all").
 */
export function parseFiniteTimeRange(
  value: string | null,
  fallback: FiniteTimeRange
): FiniteTimeRange {
  return value === "24h" || value === "7d" || value === "30d" ? value : fallback
}

/**
 * Parses a `range` query param into any accepted range (including "all"),
 * falling back when the value is missing or unrecognized.
 */
export function parseTimeRange(value: string | null, fallback: TimeRange): TimeRange {
  if (value === "all" || value === "24h" || value === "7d" || value === "30d") return value
  return fallback
}

/**
 * Parses the `excludeAdmins` query param shared by the admin analytics
 * routes: admin activity is excluded from the numbers by default, and
 * callers opt back in with `?excludeAdmins=false`.
 */
export function parseExcludeAdmins(searchParams: URLSearchParams): boolean {
  return searchParams.get("excludeAdmins") !== "false"
}

/** Time-series bucket granularity. Long windows are down-sampled so charts stay
 * readable instead of plotting thousands of daily points. */
export type Bucket = "day" | "week" | "month"

/** Picks a bucket size for a window spanning `days` days. */
export function getBucket(days: number): Bucket {
  if (days <= 90) return "day"
  if (days <= 730) return "week"
  return "month"
}

/** Postgres interval-literal step between buckets, for `generate_series`. */
export function getBucketStep(bucket: Bucket): string {
  switch (bucket) {
    case "week":
      return "1 week"
    case "month":
      return "1 month"
    default:
      return "1 day"
  }
}

/**
 * For the "all" range there is no fixed window, so derive the interval/days
 * dynamically from the earliest relevant row (e.g. the earliest ActivityLog
 * entry, or the earliest purchase). Falls back to 1 day when `minDate` is
 * null (no rows yet).
 */
function windowFromEarliestDate(minDate: Date | null): { interval: string; days: number } {
  if (!minDate) {
    return { interval: "1 day", days: 1 }
  }
  const diffMs = Date.now() - new Date(minDate).getTime()
  const days = Math.max(1, Math.ceil(diffMs / (1000 * 60 * 60 * 24)))
  return { interval: `${days} days`, days }
}

/**
 * Same as `windowFromEarliestDate`, but runs the `MIN(...)` lookup itself —
 * callers just supply the raw-SQL fragment for which table/filter to scan.
 * `earliestQuery` must select a single `min` column (e.g.
 * `` Prisma.sql`SELECT MIN("createdAt") as min FROM "ActivityLog"` ``).
 */
export async function allTimeWindowFrom(
  earliestQuery: Prisma.Sql
): Promise<{ interval: string; days: number }> {
  const earliest = await prisma.$queryRaw<Array<{ min: Date | null }>>(earliestQuery)
  return windowFromEarliestDate(earliest[0]?.min ?? null)
}
