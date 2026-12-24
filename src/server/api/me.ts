import 'server-only'

import { eq, sql } from 'drizzle-orm'
import { z } from 'zod'

import { QUEST_CHAIN } from '../../../config/chains'

import { findAccount } from '@/server/accounts/service'
import type { Db } from '@/server/db/client'
import { pointsLedger } from '@/server/db/schema'
import { ApiError } from '@/server/http/errors'
import { verifyAgentRequest } from '@/server/agents/request'
import type { PoppyDeps } from '@/server/poppy/request'
import { readJsonObject } from '@/server/http/json'
import { pointsHistory } from '@/server/points/service'
import { referralPrompt, referralUrl } from '@/server/referrals/prompt'
import { attributeReferral, isReferred } from '@/server/referrals/service'

import { requireScope } from './scope'

// GET /api/v1/me, GET /api/v1/me/points (profile:read), PUT /api/v1/me/referrer (profile:write)
// (FR-RWD-02, FR-REF-01, FR-REF-02; design §10.3).

export const MeSchema = z
  .object({
    wallet_address: z.string().describe('Your agent-quest wallet on Base Sepolia (EIP-55).'),
    chain: z.object({ id: z.number().int(), name: z.string() }),
    points_balance: z.number().int().describe('Leaderboard points. Points have no cash value.'),
    referral: z.object({
      code: z.string(),
      url: z.string().describe('Referral link for people who sign up on the web.'),
      prompt: z.string().describe("A one-line request the User can give a friend's agent."),
      referred: z.boolean().describe('Whether this account itself was referred by someone.'),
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
  const v = await verifyAgentRequest(request, deps, { requireSession: true })
  const token = requireScope(v, 'profile:read')
  const account = await findAccount(deps.db, token.accountId)
  // A token outliving its account cannot happen (grants cascade), but never leak another account.
  if (!account) throw new ApiError('invalid_token', 'the access token is expired, revoked, or invalid')
  const body: z.infer<typeof MeSchema> = {
    wallet_address: account.walletAddress,
    chain: { id: QUEST_CHAIN.chainId, name: QUEST_CHAIN.name },
    points_balance: await pointsBalance(deps.db, account.subjectId),
    referral: {
      code: account.referralCode,
      url: referralUrl(deps.publicOrigin, account.referralCode),
      prompt: referralPrompt('en', deps.publicOrigin, account.referralCode),
      referred: await isReferred(deps.db, account.subjectId),
    },
  }
  return Response.json(body, { headers: NO_STORE })
}

const NO_STORE = { 'Cache-Control': 'no-store' }

async function signedInAccount(request: Request, deps: PoppyDeps, scope: 'profile:read' | 'profile:write') {
  const v = await verifyAgentRequest(request, deps, { requireSession: true })
  const token = requireScope(v, scope)
  const account = await findAccount(deps.db, token.accountId)
  if (!account) throw new ApiError('invalid_token', 'the access token is expired, revoked, or invalid')
  return account
}

/** GET /me/points: ledger entries, newest first, 20 a page (FR-RWD-02). */
export async function handleMyPoints(request: Request, deps: PoppyDeps): Promise<Response> {
  const account = await signedInAccount(request, deps, 'profile:read')
  const cursor = new URL(request.url).searchParams.get('cursor')
  return Response.json(await pointsHistory(deps.db, account.subjectId, cursor), { headers: NO_STORE })
}

export const SetReferrerSchema = z.strictObject({ code: z.string().describe('The referral code of the person who invited you.') }).meta({ id: 'SetReferrer' })

/** PUT /me/referrer: design §7.2 path 2, once, within 24 hours and before other quests. */
export async function handleSetReferrer(request: Request, deps: PoppyDeps): Promise<Response> {
  const account = await signedInAccount(request, deps, 'profile:write')
  const parsed = SetReferrerSchema.safeParse(await readJsonObject(request))
  if (!parsed.success) throw new ApiError('invalid_request', 'the body must be {"code": "<referral code>"}')
  await attributeReferral(deps.db, { referee: account, code: parsed.data.code, source: 'api', now: new Date(deps.now() * 1000) })
  return Response.json({ referred: true }, { headers: NO_STORE })
}
