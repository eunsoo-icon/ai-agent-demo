import 'server-only'

import { findAccount } from '@/server/accounts/service'
import { leaderboard } from '@/server/points/service'
import { verifyAgentRequest } from '@/server/agents/request'
import type { PoppyDeps } from '@/server/poppy/request'

import { accountWithScope } from './scope'

// GET /api/v1/leaderboard (FR-RWD-03, design §7.3): no sign-in needed; an access token with
// profile:read adds `me`. Uses no Session claims, so a request without the header is answered.

export async function handleLeaderboard(request: Request, deps: PoppyDeps): Promise<Response> {
  const v = await verifyAgentRequest(request, deps, { requireSession: false })
  const accountId = accountWithScope(v, 'profile:read')
  const account = accountId ? await findAccount(deps.db, accountId) : null
  const body = await leaderboard(deps.db, new Date(deps.now() * 1000), account?.subjectId)
  return Response.json(body, { headers: { 'Cache-Control': account ? 'no-store' : 'public, max-age=30' } })
}
