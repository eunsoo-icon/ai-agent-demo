import 'server-only'

import { and, eq, gt, lt } from 'drizzle-orm'

import { randomToken, sha256 } from '@/server/crypto'
import type { Db } from '@/server/db/client'
import { webSessions } from '@/server/db/schema'

// Web sign-in session (design §4.2): a random 32-byte cookie, stored only as SHA-256, 7 days.

export const WEB_SESSION_TTL_SEC = 7 * 24 * 60 * 60
const LAST_SEEN_UPDATE_SEC = 60
const CLEANUP_PROBABILITY = 0.01

/**
 * The stored key covers the sign-in realm (IdentityProvider.realm: which Privy app) as well as the
 * cookie. After a move to another Privy app the old cookies match no row, so those browsers are
 * signed out instead of keeping a user id the new app does not know. Old rows expire and are cleaned.
 */
function sessionIdHash(realm: string, token: string): string {
  return sha256(`${realm}\n${token}`)
}

/** `__Host-` needs Secure, so local http development uses a plain name (design §4.2). */
export function webSessionCookieName(publicOrigin: string): string {
  return publicOrigin.startsWith('https://') ? '__Host-aq_session' : 'aq_session'
}

export function webSessionCookieOptions(publicOrigin: string) {
  return {
    httpOnly: true,
    secure: publicOrigin.startsWith('https://'),
    sameSite: 'lax' as const,
    path: '/',
    maxAge: WEB_SESSION_TTL_SEC,
  }
}

export interface WebSession {
  idHash: string
  privyUserId: string
  accountId: string | null
}

export async function createWebSession(
  db: Db,
  input: { realm: string; privyUserId: string; accountId: string | null },
  now: Date,
  random: () => number = Math.random,
): Promise<string> {
  if (random() < CLEANUP_PROBABILITY) await db.delete(webSessions).where(lt(webSessions.expiresAt, now))
  const token = randomToken(32)
  await db.insert(webSessions).values({
    idHash: sessionIdHash(input.realm, token),
    privyUserId: input.privyUserId,
    accountId: input.accountId,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + WEB_SESSION_TTL_SEC * 1000),
  })
  return token
}

export async function readWebSession(db: Db, realm: string, token: string | undefined, now: Date): Promise<WebSession | null> {
  if (!token || token.length > 100) return null
  const idHash = sessionIdHash(realm, token)
  const [row] = await db
    .select()
    .from(webSessions)
    .where(and(eq(webSessions.idHash, idHash), gt(webSessions.expiresAt, now)))
    .limit(1)
  if (!row) return null
  if (now.getTime() - row.lastSeenAt.getTime() > LAST_SEEN_UPDATE_SEC * 1000) {
    await db.update(webSessions).set({ lastSeenAt: now }).where(eq(webSessions.idHash, idHash))
  }
  return { idHash, privyUserId: row.privyUserId, accountId: row.accountId }
}

/** Links a signed-in browser to the account it just created. */
export async function attachAccount(db: Db, idHash: string, accountId: string): Promise<void> {
  await db.update(webSessions).set({ accountId }).where(eq(webSessions.idHash, idHash))
}

export async function deleteWebSession(db: Db, realm: string, token: string | undefined): Promise<void> {
  if (!token) return
  await db.delete(webSessions).where(eq(webSessions.idHash, sessionIdHash(realm, token)))
}
