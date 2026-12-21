import { connection } from 'next/server'

import { handleMyPoints } from '@/server/api/me'
import { publicOrigin } from '@/server/config/public'
import { appDeps } from '@/server/context'
import { withErrors } from '@/server/http/errors'
import { withUsage } from '@/server/ops/usage'

const handler = withErrors(
  (request: Request) => handleMyPoints(request, appDeps()),
  () => ({ resourceMetadataUrl: `${publicOrigin()}/.well-known/oauth-protected-resource` }),
)

const counted = withUsage('GET /api/v1/me/points', handler, appDeps)

export async function GET(request: Request) {
  await connection()
  return counted(request)
}
