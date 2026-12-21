import { connection } from 'next/server'

import { handleGetQuest } from '@/server/api/quests'
import { appDeps } from '@/server/context'
import { withErrors } from '@/server/http/errors'
import { withUsage } from '@/server/ops/usage'

const handler = withErrors(async (request: Request, ctx: RouteContext<'/api/v1/quests/[questId]'>) => {
  const { questId } = await ctx.params
  return handleGetQuest(request, appDeps(), questId)
})

const counted = withUsage('GET /api/v1/quests/{questId}', handler, appDeps)

export async function GET(request: Request, ctx: RouteContext<'/api/v1/quests/[questId]'>) {
  await connection() // see ../route.ts
  return counted(request, ctx)
}
