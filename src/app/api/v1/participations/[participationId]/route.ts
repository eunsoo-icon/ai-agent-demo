import { connection } from 'next/server'

import { handleGetParticipation } from '@/server/api/participations'
import { publicOrigin } from '@/server/config/public'
import { appDeps, executionDeps } from '@/server/context'
import { withErrors } from '@/server/http/errors'
import { withUsage } from '@/server/ops/usage'

const handler = withErrors(
  async (request: Request, ctx: RouteContext<'/api/v1/participations/[participationId]'>) => {
    const { participationId } = await ctx.params
    return handleGetParticipation(request, executionDeps(), participationId)
  },
  () => ({ resourceMetadataUrl: `${publicOrigin()}/.well-known/oauth-protected-resource` }),
)

const counted = withUsage('GET /api/v1/participations/{participationId}', handler, appDeps)

export async function GET(request: Request, ctx: RouteContext<'/api/v1/participations/[participationId]'>) {
  await connection() // see ../../quests/route.ts
  return counted(request, ctx)
}
