import { connection } from 'next/server'

import { handleListQuests } from '@/server/api/quests'
import { appDeps } from '@/server/context'
import { withErrors } from '@/server/http/errors'
import { withUsage } from '@/server/ops/usage'

const handler = withErrors((request: Request) => handleListQuests(request, appDeps()))

const counted = withUsage('GET /api/v1/quests', handler, appDeps)

export async function GET(request: Request) {
  // Per-request route: stop prerendering before anything opens a DB connection at build time.
  // Outside withErrors, so Next.js sees the prerender interruption instead of a 500.
  await connection()
  return counted(request)
}
