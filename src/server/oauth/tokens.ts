import 'server-only'

import { and, eq, gt, isNull, lt } from 'drizzle-orm'

import { recordAudit } from '@/server/audit/audit'
import { randomToken, sha256 } from '@/server/crypto'
import type { Db } from '@/server/db/client'
import { accounts, GRANT_REVOKED_REASONS, type GRANT_KINDS, oauthAccessTokens, oauthGrants, oauthRefreshTokens } from '@/server/db/schema'
import type { AccessTokenInfo, AccessTokenStore } from '@/server/poppy/request'

import { DEVICE_SCOPES, isScope, type Scope } from './scopes'

// Token lifetimes (design §3.5) and the token families behind them (design K-04).

export const ACCESS_TOKEN_TTL_SEC = 60 * 60
export const REFRESH_TOKEN_MAX_SEC = 90 * 24 * 60 * 60
export const REFRESH_TOKEN_IDLE_SEC = 30 * 24 * 60 * 60
const GRANT_LAST_USED_RESOLUTION_SEC = 60

export const ACCESS_TOKEN_PREFIX = 'aq_at_'
/** Tokens of device connections, used without a Poppy Session (design §18.7.3). */
export const DEVICE_TOKEN_PREFIX = 'aq_dt_'
type TokenPrefix = typeof ACCESS_TOKEN_PREFIX | typeof DEVICE_TOKEN_PREFIX

export type GrantRevokedReason = (typeof GRANT_REVOKED_REASONS)[number]

export interface IssuedTokens {
  access_token: string
  token_type: 'Bearer'
  expires_in: number
  refresh_token: string
  scope: string
}

/** Refresh tokens expire 90 days after sign-in, or after 30 days unused (design §3.5). */
export function refreshExpiry(grantCreatedAt: Date, now: Date): Date {
  return new Date(Math.min(grantCreatedAt.getTime() + REFRESH_TOKEN_MAX_SEC * 1000, now.getTime() + REFRESH_TOKEN_IDLE_SEC * 1000))
}

export async function issueAccessToken(
  db: Db,
  grant: { id: string; clientId: string },
  scopes: readonly Scope[],
  now: Date,
  opts: { prefix: TokenPrefix; ttlSec: number } = { prefix: ACCESS_TOKEN_PREFIX, ttlSec: ACCESS_TOKEN_TTL_SEC },
): Promise<string> {
  const token = randomToken(32, opts.prefix)
  await db.insert(oauthAccessTokens).values({
    tokenHash: sha256(token),
    grantId: grant.id,
    clientId: grant.clientId,
    scopes: [...scopes],
    createdAt: now,
    expiresAt: new Date(now.getTime() + opts.ttlSec * 1000),
  })
  return token
}

export async function issueRefreshToken(
  db: Db,
  grant: { id: string; createdAt: Date },
  now: Date,
  parentHash: string | null = null,
): Promise<string> {
  const token = randomToken(32, 'aq_rt_')
  await db.insert(oauthRefreshTokens).values({
    tokenHash: sha256(token),
    grantId: grant.id,
    parentHash,
    createdAt: now,
    expiresAt: refreshExpiry(grant.createdAt, now),
  })
  return token
}

/**
 * Revokes a grant and with it every access and refresh token of the family (RFC 7009 §2.1; design
 * §3.3.4). Access tokens are checked against the grant on each request, so this takes effect at
 * once; the rows are deleted too. Returns false if it was already revoked.
 */
export async function revokeGrant(
  db: Db,
  grantId: string,
  reason: GrantRevokedReason,
  now: Date,
  actor: { type: 'agent' | 'user' | 'system'; id?: string | null },
): Promise<boolean> {
  const rows = await db
    .update(oauthGrants)
    .set({ revokedAt: now, revokedReason: reason })
    .where(and(eq(oauthGrants.id, grantId), isNull(oauthGrants.revokedAt)))
    .returning({ accountId: oauthGrants.accountId })
  if (rows.length === 0) return false
  await db.delete(oauthAccessTokens).where(eq(oauthAccessTokens.grantId, grantId))
  if (reason !== 'user_disconnected' && reason !== 'account_withdrawn') {
    const [acct] = await db.select({ subjectId: accounts.subjectId }).from(accounts).where(eq(accounts.id, rows[0].accountId))
    await recordAudit(db, {
      type: 'agent.token_revoked',
      subjectId: acct?.subjectId ?? null,
      actor,
      target: { type: 'grant', id: grantId },
      metadata: { grantId, reason },
      at: now,
    })
  }
  return true
}

/**
 * Access token lookup for resources (spec §5.3 check 3, §7): unexpired and its grant not revoked.
 * The two kinds never stand in for each other: the prefix and the grant's stored kind must agree
 * (design §18.7.3).
 */
export class PgAccessTokenStore implements AccessTokenStore {
  constructor(private readonly db: Db) {}

  lookup(token: string, nowSec: number): Promise<AccessTokenInfo | null> {
    return this.find(token, nowSec, ACCESS_TOKEN_PREFIX, 'poppy')
  }

  async lookupDevice(token: string, nowSec: number): Promise<AccessTokenInfo | null> {
    const info = await this.find(token, nowSec, DEVICE_TOKEN_PREFIX, 'device')
    return info && { ...info, scopes: info.scopes.filter((s) => (DEVICE_SCOPES as readonly string[]).includes(s)) }
  }

  private async find(token: string, nowSec: number, prefix: TokenPrefix, kind: (typeof GRANT_KINDS)[number]): Promise<AccessTokenInfo | null> {
    if (!token.startsWith(prefix) || token.length > 100) return null
    const now = new Date(nowSec * 1000)
    const [row] = await this.db
      .select({
        grantId: oauthGrants.id,
        clientId: oauthAccessTokens.clientId,
        accountId: oauthGrants.accountId,
        scopes: oauthAccessTokens.scopes,
        lastUsedAt: oauthGrants.lastUsedAt,
      })
      .from(oauthAccessTokens)
      .innerJoin(oauthGrants, eq(oauthGrants.id, oauthAccessTokens.grantId))
      .where(
        and(
          eq(oauthAccessTokens.tokenHash, sha256(token)),
          gt(oauthAccessTokens.expiresAt, now),
          isNull(oauthGrants.revokedAt),
          eq(oauthGrants.kind, kind),
        ),
      )
      .limit(1)
    if (!row) return null
    if (!row.lastUsedAt || nowSec * 1000 - row.lastUsedAt.getTime() > GRANT_LAST_USED_RESOLUTION_SEC * 1000) {
      await this.db.update(oauthGrants).set({ lastUsedAt: now }).where(eq(oauthGrants.id, row.grantId))
    }
    return { grantId: row.grantId, clientId: row.clientId, accountId: row.accountId, scopes: row.scopes.filter(isScope) }
  }
}

/** Expired access tokens and long-dead refresh tokens; called opportunistically and by cron (P4). */
export async function deleteExpiredTokens(db: Db, now: Date): Promise<void> {
  await db.delete(oauthAccessTokens).where(lt(oauthAccessTokens.expiresAt, now))
  // Rotated tokens stay until well past expiry so a replayed one is still recognised (design §3.3.3).
  await db.delete(oauthRefreshTokens).where(lt(oauthRefreshTokens.expiresAt, new Date(now.getTime() - REFRESH_TOKEN_IDLE_SEC * 1000)))
}

/** Active grants of one agent for one account (design §4.3 "connected"). */
export async function activeGrantIds(db: Db, accountId: string, clientId: string): Promise<string[]> {
  const rows = await db
    .select({ id: oauthGrants.id })
    .from(oauthGrants)
    .where(and(eq(oauthGrants.accountId, accountId), eq(oauthGrants.clientId, clientId), isNull(oauthGrants.revokedAt)))
  return rows.map((r) => r.id)
}

