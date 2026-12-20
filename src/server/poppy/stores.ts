import 'server-only'

import { and, eq, isNull, lt } from 'drizzle-orm'

import type { Db } from '@/server/db/client'
import { agentIdentities, poppyClients, poppyReplay, poppySessions } from '@/server/db/schema'
import { ApiError } from '@/server/http/errors'

import type { ReplayStore } from './session'

const CLEANUP_PROBABILITY = 0.01

/** Postgres replay store (design §11.3). The affected row count of ON CONFLICT DO NOTHING decides. */
export class PgReplayStore implements ReplayStore {
  constructor(
    private readonly db: Db,
    private readonly kind: 'session' | 'assertion' = 'session',
    private readonly random: () => number = Math.random,
  ) {}

  async use(clientId: string, jti: string, expiresAtSec: number, nowSec: number): Promise<boolean> {
    if (this.random() < CLEANUP_PROBABILITY) {
      await this.db.delete(poppyReplay).where(lt(poppyReplay.expiresAt, new Date(nowSec * 1000)))
    }
    const rows = await this.db
      .insert(poppyReplay)
      .values({ kind: this.kind, clientId, jti, expiresAt: new Date(expiresAtSec * 1000) })
      .onConflictDoNothing()
      .returning({ jti: poppyReplay.jti })
    return rows.length === 1
  }
}

/** Refused agents get invalid_session at every resource (spec §4.1; design §3.2 step 10). */
export async function assertClientAllowed(db: Db, clientId: string): Promise<void> {
  const rows = await db
    .select({ blocked: poppyClients.blocked })
    .from(poppyClients)
    .where(eq(poppyClients.clientId, clientId))
    .limit(1)
  if (rows[0]?.blocked) throw new ApiError('invalid_session', 'this agent is not accepted')
}

/** Records an agent the first time it verifies, with display data from its client metadata. */
export async function rememberClient(db: Db, clientId: string, display: { name?: string; logoUri?: string }) {
  const values = { displayName: display.name ?? null, logoUri: display.logoUri ?? null }
  await db
    .insert(poppyClients)
    .values({ clientId, ...values })
    .onConflictDoUpdate({ target: poppyClients.clientId, set: { ...values, updatedAt: new Date() } })
}

/**
 * Signs the Session in to the token's account and records which agent User ID belongs to the
 * account (FR-ACC-03, design §4.3). A token for a different account than the Session used before
 * gets session_ended (spec §5.4).
 */
export async function bindSessionAccount(
  db: Db,
  c: SessionClaims,
  session: SessionRecord,
  accountId: string,
  nowSec: number,
): Promise<void> {
  const now = new Date(nowSec * 1000)
  if (session.accountId && session.accountId !== accountId) {
    throw new ApiError('session_ended', 'this Session used another account; start a new Session')
  }
  if (!session.accountId) {
    const rows = await db
      .update(poppySessions)
      .set({ accountId })
      .where(and(eq(poppySessions.clientId, c.clientId), eq(poppySessions.sid, c.sid), isNull(poppySessions.accountId)))
      .returning({ sid: poppySessions.sid })
    if (rows.length === 0) {
      // Another request bound it first; it must be the same account.
      const [s] = await db
        .select({ accountId: poppySessions.accountId })
        .from(poppySessions)
        .where(and(eq(poppySessions.clientId, c.clientId), eq(poppySessions.sid, c.sid)))
      if (s?.accountId !== accountId) throw new ApiError('session_ended', 'this Session used another account; start a new Session')
    }
    session.accountId = accountId
  }
  await db
    .insert(agentIdentities)
    .values({ accountId, clientId: c.clientId, poppyUserId: c.userId, agentId: c.agentId ?? null, firstSeenAt: now, lastSeenAt: now })
    .onConflictDoUpdate({
      target: [agentIdentities.accountId, agentIdentities.clientId, agentIdentities.poppyUserId],
      set: { lastSeenAt: now, agentId: c.agentId ?? null },
      setWhere: lt(agentIdentities.lastSeenAt, new Date((nowSec - LAST_SEEN_RESOLUTION_SEC) * 1000)),
    })
}

export interface SessionClaims {
  clientId: string
  sid: string
  userId: string
  agentId?: string
}

export interface SessionRecord {
  created: boolean
  accountId: string | null
}

/** last_seen_at is written at most once a minute per session (design §9.2). */
const LAST_SEEN_RESOLUTION_SEC = 60

/**
 * Finds or starts the Session (spec §5.3 check 4, §5.4; design §3.2 step 9). The first verified
 * Session JWT fixes the User ID and Agent ID; later ones with other values are rejected.
 */
export async function findOrStartSession(
  db: Db,
  c: SessionClaims,
  nowSec: number,
  /** Runs before a new Session is stored, e.g. the new-sessions rate limit. May throw. */
  beforeStart: () => Promise<void> = async () => {},
): Promise<SessionRecord> {
  const now = new Date(nowSec * 1000)
  const select = () =>
    db
      .select()
      .from(poppySessions)
      .where(and(eq(poppySessions.clientId, c.clientId), eq(poppySessions.sid, c.sid)))
      .limit(1)

  let s = (await select())[0]
  if (!s) {
    await beforeStart()
    const inserted = await db
      .insert(poppySessions)
      .values({
        clientId: c.clientId,
        sid: c.sid,
        poppyUserId: c.userId,
        agentId: c.agentId ?? null,
        createdAt: now,
        lastSeenAt: now,
      })
      .onConflictDoNothing()
      .returning({ sid: poppySessions.sid })
    if (inserted.length === 1) return { created: true, accountId: null }
    // Another request started the same Session first.
    s = (await select())[0]
    if (!s) throw new ApiError('temporarily_unavailable', 'session store is not consistent; retry', { retryAfterSec: 1 })
  }
  if (s.poppyUserId !== c.userId || (s.agentId ?? undefined) !== c.agentId) {
    throw new ApiError('invalid_session', 'sub or agent_id differs from the start of this Session')
  }
  if (s.endedAt) throw new ApiError('session_ended', 'this Session has ended; start a new one')

  await db
    .update(poppySessions)
    .set({ lastSeenAt: now })
    .where(
      and(
        eq(poppySessions.clientId, c.clientId),
        eq(poppySessions.sid, c.sid),
        lt(poppySessions.lastSeenAt, new Date((nowSec - LAST_SEEN_RESOLUTION_SEC) * 1000)),
      ),
    )
  return { created: false, accountId: s.accountId }
}
