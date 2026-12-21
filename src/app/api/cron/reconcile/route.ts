import { connection } from 'next/server'

import { executionDeps } from '@/server/context'
import { withErrors } from '@/server/http/errors'
import { handleCron } from '@/server/ops/cron'

// Vercel Cron, daily 03:00 UTC (vercel.json), Authorization: Bearer ${CRON_SECRET} (design §6.5 path 4).
const handler = withErrors((request: Request) => handleCron(request, executionDeps()))

export async function GET(request: Request) {
  await connection() // per request; never prerendered
  return handler(request)
}
