import 'server-only'

import { ApiError } from '@/server/http/errors'
import { verifyAgentRequest } from '@/server/agents/request'
import type { PoppyDeps } from '@/server/poppy/request'
import { getQuest, listQuests } from '@/server/quests/service'

import { accountWithScope } from './scope'

// GET /api/v1/quests and /api/v1/quests/{questId} (design §10.3).
// They use no Session claims, so a request without the header is answered (spec §5.3); a header
// that is present is verified and its failure reported (design §10.3). An access token with
// quests:read adds my_status.

const QUEST_ID = /^[a-z0-9][a-z0-9-]{0,63}$/

// Per-caller fields (my_status, from P3) may appear, so shared caches must not keep the body.
const LIST_HEADERS = { 'Cache-Control': 'private, max-age=0' }

export async function handleListQuests(request: Request, deps: PoppyDeps): Promise<Response> {
  const v = await verifyAgentRequest(request, deps, { requireSession: false })
  const quests = await listQuests(deps.db, new Date(deps.now() * 1000), accountWithScope(v, 'quests:read'))
  return Response.json({ quests }, { headers: LIST_HEADERS })
}

export async function handleGetQuest(request: Request, deps: PoppyDeps, questId: string): Promise<Response> {
  const v = await verifyAgentRequest(request, deps, { requireSession: false })
  if (!QUEST_ID.test(questId)) throw new ApiError('quest_not_found', 'no such quest')
  const quest = await getQuest(deps.db, questId, new Date(deps.now() * 1000), accountWithScope(v, 'quests:read'))
  return Response.json(quest, { headers: LIST_HEADERS })
}
