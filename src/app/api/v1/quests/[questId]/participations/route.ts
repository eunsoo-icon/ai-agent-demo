import { connection } from 'next/server'

import { handleJoinQuest } from '@/server/api/participations'
import { publicOrigin } from '@/server/config/public'
import { appDeps, executionDeps } from '@/server/context'
import { withErrors } from '@/server/http/errors'
import { withUsage } from '@/server/ops/usage'

const handler = withErrors(
  async (request: Request, ctx: RouteContext<'/api/v1/quests/[questId]/participations'>) => {
    const { questId } = await ctx.params
    return handleJoinQuest(request, executionDeps(), questId)
  },
  () => ({ resourceMetadataUrl: `${publicOrigin()}/.well-known/oauth-protected-resource` }),
)

const counted = withUsage('POST /api/v1/quests/{questId}/participations', handler, appDeps)

export async function POST(request: Request, ctx: RouteContext<'/api/v1/quests/[questId]/participations'>) {
  await connection() // see ../../route.ts
  return counted(request, ctx)
}
