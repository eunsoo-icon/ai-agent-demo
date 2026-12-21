import { connection } from 'next/server'

import { handleListMyParticipations } from '@/server/api/participations'
import { publicOrigin } from '@/server/config/public'
import { appDeps, executionDeps } from '@/server/context'
import { withErrors } from '@/server/http/errors'
import { withUsage } from '@/server/ops/usage'

const handler = withErrors(
  (request: Request) => handleListMyParticipations(request, executionDeps()),
  () => ({ resourceMetadataUrl: `${publicOrigin()}/.well-known/oauth-protected-resource` }),
)

const counted = withUsage('GET /api/v1/me/participations', handler, appDeps)

export async function GET(request: Request) {
  await connection() // see ../../quests/route.ts
  return counted(request)
}
