import 'server-only'

import { ApiError } from '@/server/http/errors'
import { verifyPoppyRequest, type PoppyDeps } from '@/server/poppy/request'
import { getQuest, listQuests } from '@/server/quests/service'

// GET /api/v1/quests and /api/v1/quests/{questId} (design §10.3).
// These use no Session claims yet, so a request without the header is answered (spec §1.1); a
// header that is present is verified and its failure reported (design §10.3).

const QUEST_ID = /^[a-z0-9][a-z0-9-]{0,63}$/

// Per-caller fields (my_status, from P3) may appear, so shared caches must not keep the body.
const LIST_HEADERS = { 'Cache-Control': 'private, max-age=0' }

export async function handleListQuests(request: Request, deps: PoppyDeps): Promise<Response> {
  await verifyPoppyRequest(request, deps, { requireSession: false })
  const quests = await listQuests(deps.db, new Date(deps.now() * 1000))
  return Response.json({ quests }, { headers: LIST_HEADERS })
}

export async function handleGetQuest(request: Request, deps: PoppyDeps, questId: string): Promise<Response> {
  await verifyPoppyRequest(request, deps, { requireSession: false })
  if (!QUEST_ID.test(questId)) throw new ApiError('quest_not_found', 'no such quest')
  const quest = await getQuest(deps.db, questId, new Date(deps.now() * 1000))
  return Response.json(quest, { headers: LIST_HEADERS })
}
