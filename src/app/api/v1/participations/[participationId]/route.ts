import { connection } from 'next/server'

import { handleGetParticipation } from '@/server/api/participations'
import { publicOrigin } from '@/server/config/public'
import { executionDeps } from '@/server/context'
import { withErrors } from '@/server/http/errors'

const handler = withErrors(
  async (request: Request, ctx: RouteContext<'/api/v1/participations/[participationId]'>) => {
    const { participationId } = await ctx.params
    return handleGetParticipation(request, executionDeps(), participationId)
  },
  () => ({ resourceMetadataUrl: `${publicOrigin()}/.well-known/oauth-protected-resource` }),
)

export async function GET(request: Request, ctx: RouteContext<'/api/v1/participations/[participationId]'>) {
  await connection() // see ../../quests/route.ts
  return handler(request, ctx)
}
