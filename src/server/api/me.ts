import 'server-only'

import { eq, sql } from 'drizzle-orm'
import { z } from 'zod'

import { findAccount } from '@/server/accounts/service'
import { BASE_SEPOLIA_CHAIN_ID } from '@/server/config/env'
import type { Db } from '@/server/db/client'
import { pointsLedger } from '@/server/db/schema'
import { ApiError } from '@/server/http/errors'
import { verifyPoppyRequest, type PoppyDeps } from '@/server/poppy/request'
import { referralPrompt } from '@/server/referrals/prompt'

import { requireScope } from './scope'

// GET /api/v1/me (profile:read; FR-RWD-02, FR-REF-01; design §10.3).

export const MeSchema = z
  .object({
    wallet_address: z.string().describe('Your agent-quest wallet on Base Sepolia (EIP-55).'),
    chain: z.object({ id: z.number().int(), name: z.string() }),
    points_balance: z.number().int().describe('Leaderboard points. Points have no cash value.'),
    referral: z.object({
      code: z.string(),
      prompt: z.string().describe("A one-line request the User can give a friend's agent."),
    }),
  })
  .meta({ id: 'Me' })

export async function pointsBalance(db: Db, subjectId: string): Promise<number> {
  const [row] = await db
    .select({ total: sql<string | null>`sum(${pointsLedger.delta})` })
    .from(pointsLedger)
    .where(eq(pointsLedger.subjectId, subjectId))
  return Number(row?.total ?? 0)
}

export async function handleMe(request: Request, deps: PoppyDeps): Promise<Response> {
  const v = await verifyPoppyRequest(request, deps, { requireSession: true })
  const token = requireScope(v, 'profile:read')
  const account = await findAccount(deps.db, token.accountId)
  // A token outliving its account cannot happen (grants cascade), but never leak another account.
  if (!account) throw new ApiError('invalid_token', 'the access token is expired, revoked, or invalid')
  const body: z.infer<typeof MeSchema> = {
    wallet_address: account.walletAddress,
    chain: { id: BASE_SEPOLIA_CHAIN_ID, name: 'Base Sepolia' },
    points_balance: await pointsBalance(deps.db, account.subjectId),
    referral: { code: account.referralCode, prompt: referralPrompt('en', deps.publicOrigin, account.referralCode) },
  }
  return Response.json(body, { headers: { 'Cache-Control': 'no-store' } })
}
