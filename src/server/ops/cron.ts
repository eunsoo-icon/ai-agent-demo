import 'server-only'

import { createHash, timingSafeEqual } from 'node:crypto'

import { and, isNotNull, lt, or } from 'drizzle-orm'

import {
  deviceAuthorizations,
  oauthAccessTokens,
  oauthAuthorizationRequests,
  oauthCodes,
  oauthRefreshTokens,
  poppyReplay,
  poppySessions,
  rateLimitCounters,
  webhookEvents,
  webSessions,
} from '@/server/db/schema'
import { drainPrivyCleanup } from '@/server/accounts/withdraw'
import type { IdentityProvider } from '@/server/auth/identity'
import type { Db } from '@/server/db/client'
import { createLogger } from '@/server/log'
import { openParticipationIds, reconcileParticipation, type ExecutionDeps } from '@/server/quests/reconcile'
import { watchSignerQuorum, type QuorumExpectation, type QuorumSource, type WatchResult } from '@/server/wallet/quorum-watch'

// GET /api/cron/reconcile (design §6.5 path 4, §10.5): quorum watch first (§12.5), then open
// participations, then Privy users left after withdrawal (§4.4), then expired rows (§11.3).

const log = createLogger('cron')

/** Participations one run reconciles; the rest wait for the next run or a read. */
export const CRON_BATCH = 50
const DAY_MS = 86_400_000

export interface CronDeps extends ExecutionDeps {
  cronSecret: string | undefined
  quorum: { source: QuorumSource; expect: QuorumExpectation } | null
  identity: IdentityProvider
}

function sameSecret(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

export async function cleanupExpired(db: Db, now: Date): Promise<Record<string, number>> {
  const counts: Record<string, number> = {}
  const del = async (name: string, q: Promise<unknown[]>) => (counts[name] = (await q).length)
  await del('poppy_replay', db.delete(poppyReplay).where(lt(poppyReplay.expiresAt, now)).returning({ k: poppyReplay.expiresAt }))
  await del(
    'rate_limit_counters',
    db.delete(rateLimitCounters).where(lt(rateLimitCounters.windowStart, new Date(now.getTime() - DAY_MS))).returning({ k: rateLimitCounters.windowStart }),
  )
  await del('oauth_authorization_requests', db.delete(oauthAuthorizationRequests).where(lt(oauthAuthorizationRequests.expiresAt, now)).returning({ k: oauthAuthorizationRequests.expiresAt }))
  // Kept a day past expiry, so a late poll or a reopened link still gets the right answer (design §18.7.6).
  await del(
    'device_authorizations',
    db.delete(deviceAuthorizations).where(lt(deviceAuthorizations.expiresAt, new Date(now.getTime() - DAY_MS))).returning({ k: deviceAuthorizations.expiresAt }),
  )
  await del('oauth_codes', db.delete(oauthCodes).where(lt(oauthCodes.expiresAt, now)).returning({ k: oauthCodes.expiresAt }))
  await del('oauth_access_tokens', db.delete(oauthAccessTokens).where(lt(oauthAccessTokens.expiresAt, now)).returning({ k: oauthAccessTokens.expiresAt }))
  await del('oauth_refresh_tokens', db.delete(oauthRefreshTokens).where(lt(oauthRefreshTokens.expiresAt, now)).returning({ k: oauthRefreshTokens.expiresAt }))
  // Sessions idle for a day, and ended ones after 7 days (design §9.2 Poppy 테이블).
  await del(
    'poppy_sessions',
    db
      .delete(poppySessions)
      .where(
        or(
          lt(poppySessions.lastSeenAt, new Date(now.getTime() - DAY_MS)),
          and(isNotNull(poppySessions.endedAt), lt(poppySessions.endedAt, new Date(now.getTime() - 7 * DAY_MS))),
        ),
      )
      .returning({ k: poppySessions.sid }),
  )
  await del('web_sessions', db.delete(webSessions).where(lt(webSessions.expiresAt, now)).returning({ k: webSessions.expiresAt }))
  await del(
    'webhook_events',
    db.delete(webhookEvents).where(lt(webhookEvents.receivedAt, new Date(now.getTime() - 7 * DAY_MS))).returning({ k: webhookEvents.receivedAt }),
  )
  return counts
}

export async function handleCron(request: Request, deps: CronDeps): Promise<Response> {
  const auth = request.headers.get('authorization') ?? ''
  if (!deps.cronSecret || !auth.startsWith('Bearer ') || !sameSecret(auth.slice(7), deps.cronSecret)) {
    return new Response(null, { status: 401 })
  }
  const now = new Date(deps.now() * 1000)
  const quorum: WatchResult | 'not_configured' = deps.quorum
    ? await watchSignerQuorum(deps.db, deps.quorum.source, deps.quorum.expect, now)
    : 'not_configured'

  const ids = await openParticipationIds(deps.db, CRON_BATCH)
  const outcomes: Record<string, number> = {}
  for (const id of ids) {
    const p = await reconcileParticipation(deps, id)
    const s = p?.status ?? 'missing'
    outcomes[s] = (outcomes[s] ?? 0) + 1
  }
  const privyUsers = await drainPrivyCleanup(deps)
  const cleaned = await cleanupExpired(deps.db, now)
  log.info('cron run', { quorum, reconciled: ids.length, outcomes, privyUsers, cleaned })
  return Response.json({ quorum, reconciled: ids.length, outcomes, privy_users: privyUsers, cleaned })
}
