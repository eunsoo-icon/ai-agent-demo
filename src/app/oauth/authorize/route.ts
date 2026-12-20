import { connection } from 'next/server'

import { appDeps } from '@/server/context'
import { handleAuthorize } from '@/server/oauth/authorize'

export async function GET(request: Request) {
  await connection() // per-request: never prerendered (see api/v1/quests/route.ts)
  return handleAuthorize(request, appDeps())
}
