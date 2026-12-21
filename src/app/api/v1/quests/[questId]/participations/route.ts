import { connection } from 'next/server'

import { handleJoinQuest } from '@/server/api/participations'
import { publicOrigin } from '@/server/config/public'
import { executionDeps } from '@/server/context'
import { withErrors } from '@/server/http/errors'

const handler = withErrors(
  async (request: Request, ctx: RouteContext<'/api/v1/quests/[questId]/participations'>) => {
    const { questId } = await ctx.params
    return handleJoinQuest(request, executionDeps(), questId)
  },
  () => ({ resourceMetadataUrl: `${publicOrigin()}/.well-known/oauth-protected-resource` }),
)

export async function POST(request: Request, ctx: RouteContext<'/api/v1/quests/[questId]/participations'>) {
  await connection() // see ../../route.ts
  return handler(request, ctx)
}
