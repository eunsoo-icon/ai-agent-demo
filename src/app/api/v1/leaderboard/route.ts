import { connection } from 'next/server'

import { handleLeaderboard } from '@/server/api/leaderboard'
import { publicOrigin } from '@/server/config/public'
import { appDeps } from '@/server/context'
import { withErrors } from '@/server/http/errors'
import { withUsage } from '@/server/ops/usage'

const handler = withErrors(
  (request: Request) => handleLeaderboard(request, appDeps()),
  () => ({ resourceMetadataUrl: `${publicOrigin()}/.well-known/oauth-protected-resource` }),
)

const counted = withUsage('GET /api/v1/leaderboard', handler, appDeps)

export async function GET(request: Request) {
  await connection()
  return counted(request)
}
