import { connection } from 'next/server'

import { handleGetQuest } from '@/server/api/quests'
import { appDeps } from '@/server/context'
import { withErrors } from '@/server/http/errors'

const handler = withErrors(async (request: Request, ctx: RouteContext<'/api/v1/quests/[questId]'>) => {
  const { questId } = await ctx.params
  return handleGetQuest(request, appDeps(), questId)
})

export async function GET(request: Request, ctx: RouteContext<'/api/v1/quests/[questId]'>) {
  await connection() // see ../route.ts
  return handler(request, ctx)
}
