import 'server-only'

import { ApiError } from '@/server/http/errors'
import { verifyAgentRequest } from '@/server/agents/request'
import type { PoppyDeps } from '@/server/poppy/request'
import {
  getParticipation,
  joinQuest,
  listParticipations,
  toParticipationDto,
  type ParticipationDto,
} from '@/server/quests/participation'
import type { ExecutionDeps } from '@/server/quests/reconcile'

import { requireScope } from './scope'

// POST /quests/{questId}/participations, GET /participations/{id}, GET /me/participations
// (design §10.3). The join body must be empty or `{}`: nothing an agent sends reaches a
// transaction (NFR-SEC-01, T-01-b).

export type ParticipationDeps = PoppyDeps & ExecutionDeps

const QUEST_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const NO_STORE = { 'Cache-Control': 'no-store' }

/** Empty, or exactly `{}` (whitespace allowed). Anything else is 400 (design §6.2 zod strict). */
export async function assertEmptyBody(request: Request): Promise<void> {
  const text = (await request.text()).trim()
  if (text === '') return
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    throw new ApiError('invalid_request', 'the request body must be empty or {}')
  }
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length > 0) {
    throw new ApiError('invalid_request', 'the request body must be empty or {}')
  }
}

function participationResponse(dto: ParticipationDto, origin: string): Response {
  const open = dto.status === 'requested' || dto.status === 'submitted'
  const headers: Record<string, string> = { ...NO_STORE }
  if (open) headers.Location = `${origin}/api/v1/participations/${dto.id}`
  return Response.json(dto, { status: open ? 202 : 200, headers })
}

export async function handleJoinQuest(request: Request, deps: ParticipationDeps, questId: string): Promise<Response> {
  const v = await verifyAgentRequest(request, deps, { requireSession: true })
  const token = requireScope(v, 'quests:execute')
  await assertEmptyBody(request)
  if (!QUEST_ID.test(questId)) throw new ApiError('quest_not_found', 'no such quest')
  const { participation } = await joinQuest(deps, { accountId: token.accountId, questId, via: 'agent', clientId: token.clientId })
  return participationResponse(toParticipationDto(participation), deps.publicOrigin)
}

export async function handleGetParticipation(request: Request, deps: ParticipationDeps, id: string): Promise<Response> {
  const v = await verifyAgentRequest(request, deps, { requireSession: true })
  const token = requireScope(v, 'quests:read')
  if (!UUID.test(id)) throw new ApiError('participation_not_found', 'no such participation')
  const p = await getParticipation(deps, token.accountId, id)
  const dto = toParticipationDto(p)
  return Response.json(dto, { headers: NO_STORE })
}

export async function handleListMyParticipations(request: Request, deps: ParticipationDeps): Promise<Response> {
  const v = await verifyAgentRequest(request, deps, { requireSession: true })
  const token = requireScope(v, 'quests:read')
  const url = new URL(request.url)
  const { items, nextCursor } = await listParticipations(deps, token.accountId, {
    status: url.searchParams.get('status'),
    cursor: url.searchParams.get('cursor'),
  })
  return Response.json({ participations: items.map(toParticipationDto), next_cursor: nextCursor }, { headers: NO_STORE })
}
