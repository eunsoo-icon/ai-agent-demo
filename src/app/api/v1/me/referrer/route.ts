import { connection } from 'next/server'

import { handleSetReferrer } from '@/server/api/me'
import { publicOrigin } from '@/server/config/public'
import { appDeps } from '@/server/context'
import { withErrors } from '@/server/http/errors'
import { withUsage } from '@/server/ops/usage'

const handler = withErrors(
  (request: Request) => handleSetReferrer(request, appDeps()),
  () => ({ resourceMetadataUrl: `${publicOrigin()}/.well-known/oauth-protected-resource` }),
)

const counted = withUsage('PUT /api/v1/me/referrer', handler, appDeps)

export async function PUT(request: Request) {
  await connection()
  return counted(request)
}
