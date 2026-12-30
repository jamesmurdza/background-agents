import {
  refreshCredentials,
  refreshResultToResponse,
} from "@/lib/server/refresh-claude-credentials"
import { verifyCronSecret } from "@/lib/server/cron-auth"

// maxDuration configures the timeout for this Vercel function. Daytona's
// first build of the ccauth image can take a few minutes; after the snapshot
// is cached, subsequent runs are fast. 300s fits Vercel's Pro plan limits;
// pre-warm the cache via `npm run seed:ccauth` to avoid cold-start risk.
export const maxDuration = 300

export async function GET(req: Request) {
  const unauthorized = verifyCronSecret(req)
  if (unauthorized) return unauthorized

  // `?force=1` bypasses the skip-while-fresh threshold so a token can be
  // regenerated on demand for testing. The hourly cron never sets it.
  const force = ["1", "true"].includes(
    new URL(req.url).searchParams.get("force") ?? "",
  )

  const result = await refreshCredentials({ force, trigger: "cron" })
  return refreshResultToResponse(result)
}
