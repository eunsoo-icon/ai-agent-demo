import 'server-only'

import { randomInt } from 'node:crypto'

import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm'

import { LIMITS, type RateLimit } from '../../../config/limits'

import type { Account } from '@/server/accounts/service'
import { recordAudit } from '@/server/audit/audit'
import { randomToken, sha256 } from '@/server/crypto'
import type { Db } from '@/server/db/client'
import { accounts, deviceAuthorizations, oauthAccessTokens, oauthGrants } from '@/server/db/schema'
import { ApiError } from '@/server/http/errors'
import { createLogger } from '@/server/log'
import { clientIp, ipKey } from '@/server/poppy/request'
import { assertNotExhausted, enforce, hit } from '@/server/ratelimit/limiter'
import { isDeviceSignInDisabled } from '@/server/settings/settings'

import { NO_STORE, OAuthError, type OAuthErrorCode } from './errors'
import { DEVICE_SCOPES, isScope, parseScopeParam, sortScopes, type Scope } from './scopes'
import { one, readForm } from './token'
import { DEVICE_TOKEN_PREFIX, issueAccessToken, revokeGrant } from './tokens'

// Device sign-in for agents that do not support Poppy (FR-INT-14; RFC 8628; design §18.7).
// Public client, no client authentication. Not Poppy's Device Sign-In (spec §4.3), which needs
// private_key_jwt: it is not advertised in poppy.json or the issuer metadata, and Poppy agents are
// refused. RFC 10027 §2 risk assessment: design §18.7.5.

const log = createLogger('device')

/** A constant, not an identity: anyone can send it. A URN, so it never looks like an agent's URL. */
export const DEVICE_CLIENT_ID = 'urn:agent-quest:device'
export const DEVICE_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:device_code'
export const DEVICE_CODE_TTL_SEC = 600
export const DEVICE_POLL_INTERVAL_SEC = 5
/** An approval given at the last moment can still be collected this long after expiry. */
const COLLECT_GRACE_SEC = 60
/** Requests may arrive this much early without `slow_down`: network delay varies. */
const POLL_TOLERANCE_SEC = 1
export const MAX_DEVICE_CONNECTIONS = 10
export const MAX_AGENT_NAME = 40

/** How long a connection lasts; the User picks, the first is the default (design §18.7.3). */
export const DEVICE_DURATIONS = { hour: 60 * 60, month: 30 * 24 * 60 * 60 } as const
export type DeviceDuration = keyof typeof DEVICE_DURATIONS

// RFC 8628 §6.1: consonants only, so no words and no look-alikes.
const USER_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ'
const USER_CODE = new RegExp(`^[${USER_CODE_ALPHABET}]{8}$`)

export const TOKEN_NOTE =
  'Keep this token in your secret store and reuse it until it expires. Do not start a new sign-in for each task. Never show it to the user.'

export interface DeviceDeps {
  db: Db
  publicOrigin: string
  now: () => number
}

/** The self-given name, made safe to show: no control or direction characters, one line, short. */
export function cleanAgentName(raw: string | null): string | null {
  if (raw === null) return null
  const text = raw.replace(/\p{White_Space}+/gu, ' ').replace(/\p{C}/gu, '').trim()
  return Array.from(text).slice(0, MAX_AGENT_NAME).join('').trim() || null
}

/** What the User typed or the link carried, as the 8 letters we store the hash of; null if it cannot be one. */
export function normalizeUserCode(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 40) return null
  const code = raw.toUpperCase().replace(/[\s-]/g, '')
  return USER_CODE.test(code) ? code : null
}

export const showUserCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`

const newUserCode = () => Array.from({ length: 8 }, () => USER_CODE_ALPHABET[randomInt(USER_CODE_ALPHABET.length)]).join('')

async function limitOr429(db: Db, limit: RateLimit, key: string, nowSec: number): Promise<void> {
  try {
    await enforce(db, limit, key, nowSec)
  } catch (err) {
    if (!(err instanceof ApiError)) throw err
    const retry = String(Math.max(1, Math.ceil(err.options.retryAfterSec ?? 1)))
    throw new OAuthError('rate_limited', err.message, { ...err.options.headers, 'Retry-After': retry })
  }
}

/** The form of a device endpoint, after the checks they share. */
async function deviceForm(request: Request, deps: DeviceDeps, limit: RateLimit): Promise<URLSearchParams> {
  await limitOr429(deps.db, limit, ipKey(clientIp(request)), deps.now())
  const form = await readForm(request)
  if (request.headers.has('poppy-session')) {
    throw new OAuthError('unauthorized_client', 'agents that support Poppy sign in with Direct Sign-In (poppyOAuth)')
  }
  return form
}

async function assertEnabled(db: Db): Promise<void> {
  if (await isDeviceSignInDisabled(db)) {
    throw new OAuthError('temporarily_unavailable', 'device sign-in is turned off for now', { 'Retry-After': '3600' })
  }
}

function assertClientId(form: URLSearchParams): void {
  if (one(form, 'client_id') !== DEVICE_CLIENT_ID) throw new OAuthError('invalid_client', `client_id must be ${DEVICE_CLIENT_ID}`)
}

/** POST /api/v1/device/code (RFC 8628 §3.1, §3.2). */
export async function handleDeviceCode(request: Request, deps: DeviceDeps): Promise<Response> {
  const form = await deviceForm(request, deps, LIMITS.deviceStartPerIp)
  await assertEnabled(deps.db)
  assertClientId(form)
  const scopes = parseScopeParam(one(form, 'scope'))
  if (!scopes || scopes.some((s) => !DEVICE_SCOPES.includes(s))) {
    throw new OAuthError('invalid_scope', `scope must name one or more of: ${DEVICE_SCOPES.join(' ')}`)
  }
  const agentName = cleanAgentName(one(form, 'agent_name'))
  const deviceCode = randomToken(32, 'aq_dc_')
  const nowSec = deps.now()
  for (let attempt = 0; attempt < 3; attempt++) {
    const userCode = newUserCode()
    const inserted = await deps.db
      .insert(deviceAuthorizations)
      .values({
        deviceCodeHash: sha256(deviceCode),
        userCodeHash: sha256(userCode),
        agentName,
        scopes,
        createdAt: new Date(nowSec * 1000),
        expiresAt: new Date((nowSec + DEVICE_CODE_TTL_SEC) * 1000),
        intervalSec: DEVICE_POLL_INTERVAL_SEC,
      })
      .onConflictDoNothing({ target: deviceAuthorizations.userCodeHash })
      .returning({ h: deviceAuthorizations.deviceCodeHash })
    if (inserted.length === 0) continue // another live request has this user code
    log.info('sign-in started', { scopes: scopes.join(' ') })
    const page = `${deps.publicOrigin}/device`
    return Response.json(
      {
        device_code: deviceCode,
        user_code: showUserCode(userCode),
        verification_uri: page,
        verification_uri_complete: `${page}?user_code=${showUserCode(userCode)}`,
        expires_in: DEVICE_CODE_TTL_SEC,
        interval: DEVICE_POLL_INTERVAL_SEC,
      },
      { headers: NO_STORE },
    )
  }
  throw new OAuthError('temporarily_unavailable', 'could not make a code, try again', { 'Retry-After': '1' })
}

type PollResult = { error: OAuthErrorCode; message: string } | { token: string; ttlSec: number; scopes: Scope[] }

/** Ends the least recently used device connections so that one more fits (design §18.7.7). */
async function makeRoom(tx: Db, accountId: string, now: Date): Promise<void> {
  const active = await tx
    .select({ id: oauthGrants.id })
    .from(oauthGrants)
    .where(and(eq(oauthGrants.accountId, accountId), eq(oauthGrants.kind, 'device'), isNull(oauthGrants.revokedAt), gt(oauthGrants.expiresAt, now)))
    .orderBy(asc(sql`coalesce(${oauthGrants.lastUsedAt}, ${oauthGrants.createdAt})`), asc(oauthGrants.createdAt))
  for (const g of active.slice(0, Math.max(0, active.length - MAX_DEVICE_CONNECTIONS + 1))) {
    await revokeGrant(tx, g.id, 'superseded', now, { type: 'system' })
  }
}

/** One poll, under a lock on its row: an approval made meanwhile is seen, and one poll gets the token. */
async function poll(db: Db, deviceCode: string, nowSec: number): Promise<PollResult> {
  const now = new Date(nowSec * 1000)
  const mine = eq(deviceAuthorizations.deviceCodeHash, sha256(deviceCode))
  return db.transaction(async (tx): Promise<PollResult> => {
    const [row] = await tx.select().from(deviceAuthorizations).where(mine).for('update')
    if (!row || row.issuedAt) return { error: 'invalid_grant', message: 'unknown or already used device_code; start again' }
    const graceMs = row.decision === 'approved' ? COLLECT_GRACE_SEC * 1000 : 0
    if (row.expiresAt.getTime() + graceMs <= now.getTime()) {
      return { error: 'expired_token', message: 'the code expired; start again if the user still wants to connect' }
    }
    const tooFast = row.lastPolledAt !== null && nowSec - row.lastPolledAt.getTime() / 1000 < row.intervalSec - POLL_TOLERANCE_SEC
    const intervalSec = row.intervalSec + (tooFast ? 5 : 0)
    await tx.update(deviceAuthorizations).set({ lastPolledAt: now, intervalSec }).where(mine)
    if (tooFast) return { error: 'slow_down', message: `wait ${intervalSec} seconds between requests` }
    if (row.decision === null) return { error: 'authorization_pending', message: 'the user has not answered yet; keep polling' }
    if (row.decision === 'denied') return { error: 'access_denied', message: 'the user declined' }

    // Approved: the table's checks say these three are set.
    const accountId = row.accountId!
    const ttlSec = row.durationSec!
    const scopes = sortScopes(row.approvedScopes!.filter(isScope).filter((s) => DEVICE_SCOPES.includes(s)))
    const [account] = await tx.select({ subjectId: accounts.subjectId }).from(accounts).where(eq(accounts.id, accountId)).for('update')
    if (!account || scopes.length === 0) return { error: 'access_denied', message: 'the approval is no longer valid' }
    // The claim: whoever sets issued_at makes the connection, whatever the lock above does.
    const claimed = await tx
      .update(deviceAuthorizations)
      .set({ issuedAt: now })
      .where(and(mine, isNull(deviceAuthorizations.issuedAt)))
      .returning({ h: deviceAuthorizations.deviceCodeHash })
    if (claimed.length === 0) return { error: 'invalid_grant', message: 'already used device_code; start again' }
    await makeRoom(tx, accountId, now)
    const [grant] = await tx
      .insert(oauthGrants)
      .values({
        accountId,
        clientId: DEVICE_CLIENT_ID,
        kind: 'device',
        agentName: row.agentName,
        scopes,
        createdAt: now,
        expiresAt: new Date(now.getTime() + ttlSec * 1000),
      })
      .returning({ id: oauthGrants.id, clientId: oauthGrants.clientId })
    const token = await issueAccessToken(tx, grant, scopes, now, { prefix: DEVICE_TOKEN_PREFIX, ttlSec })
    await recordAudit(tx, {
      type: 'agent.connected',
      subjectId: account.subjectId,
      actor: { type: 'user', id: accountId },
      target: { type: 'grant', id: grant.id },
      metadata: { grantId: grant.id, scopes },
      at: now,
    })
    log.info('token issued', { grant: grant.id, scopes: scopes.join(' '), ttlSec })
    return { token, ttlSec, scopes }
  })
}

/** POST /api/v1/device/token (RFC 8628 §3.4, §3.5). */
export async function handleDeviceToken(request: Request, deps: DeviceDeps): Promise<Response> {
  const form = await deviceForm(request, deps, LIMITS.devicePollPerIp)
  await assertEnabled(deps.db)
  if (one(form, 'grant_type') !== DEVICE_GRANT_TYPE) throw new OAuthError('unsupported_grant_type', `grant_type must be ${DEVICE_GRANT_TYPE}`)
  assertClientId(form)
  const deviceCode = one(form, 'device_code')
  if (!deviceCode) throw new OAuthError('invalid_request', 'device_code is required')
  // Returned, not thrown, out of the transaction: a refused poll must still record its time.
  const r = await poll(deps.db, deviceCode, deps.now())
  if ('error' in r) throw new OAuthError(r.error, r.message)
  return Response.json(
    { access_token: r.token, token_type: 'Bearer', expires_in: r.ttlSec, scope: r.scopes.join(' '), note: TOKEN_NOTE },
    { headers: NO_STORE },
  )
}

/** POST /api/v1/device/revoke: whoever holds the token ends its connection. Always 200 (RFC 7009 §2.2). */
export async function handleDeviceRevoke(request: Request, deps: DeviceDeps): Promise<Response> {
  const form = await deviceForm(request, deps, LIMITS.devicePollPerIp)
  const token = one(form, 'token')
  if (!token) throw new OAuthError('invalid_request', 'token is required')
  const [row] = await deps.db
    .select({ grantId: oauthGrants.id })
    .from(oauthAccessTokens)
    .innerJoin(oauthGrants, eq(oauthGrants.id, oauthAccessTokens.grantId))
    .where(and(eq(oauthAccessTokens.tokenHash, sha256(token)), eq(oauthGrants.kind, 'device')))
    .limit(1)
  if (row) await revokeGrant(deps.db, row.grantId, 'agent_revoked', new Date(deps.now() * 1000), { type: 'agent', id: DEVICE_CLIENT_ID })
  return new Response(null, { status: 200, headers: NO_STORE })
}

// ---------------------------------------------------------------- The approval page (design §18.7.4)

export type DeviceRequestView =
  | { state: 'pending'; userCode: string; agentName: string | null; scopes: Scope[]; startedAt: Date }
  | { state: 'processed' }
  | { state: 'not_found' }

/**
 * What the page shows for a code. Changes nothing about the request, so a link preview can open it.
 * Wrong codes count against the address and the account; once used up, right ones are refused too.
 */
export async function findDeviceRequest(deps: Pick<DeviceDeps, 'db' | 'now'>, userCode: string, who: { ip: string; accountId?: string }): Promise<DeviceRequestView> {
  const nowSec = deps.now()
  const keys: [RateLimit, string][] = [[LIMITS.deviceCodeMissPerIp, ipKey(who.ip)]]
  if (who.accountId) keys.push([LIMITS.deviceCodeMissPerAccount, who.accountId])
  for (const [limit, key] of keys) await assertNotExhausted(deps.db, limit, key, nowSec)
  const [row] = await deps.db.select().from(deviceAuthorizations).where(eq(deviceAuthorizations.userCodeHash, sha256(userCode))).limit(1)
  if (!row) {
    for (const [limit, key] of keys) await hit(deps.db, limit, key, nowSec)
    return { state: 'not_found' }
  }
  if (row.decision) return { state: 'processed' }
  if (row.expiresAt.getTime() <= nowSec * 1000) return { state: 'not_found' }
  return { state: 'pending', userCode, agentName: row.agentName, scopes: row.scopes.filter(isScope), startedAt: row.createdAt }
}

/** The request is gone: expired, answered, or never existed. */
export class DeviceRequestGone extends Error {}
/** An approval that is missing the confirmation, a scope, or a duration we offer. */
export class DeviceApprovalIncomplete extends Error {}

export interface DeviceApproval {
  scopes: readonly string[]
  duration: string
  /** The required "I just asked my agent for this" checkbox. */
  confirmed: boolean
}

/** The signed-in User approves, or declines with `null`. The account comes from the session only. */
export async function decideDeviceRequest(
  deps: Pick<DeviceDeps, 'db' | 'now'>,
  input: { userCode: string; account: Pick<Account, 'id'>; ip: string; approval: DeviceApproval | null },
): Promise<void> {
  const found = await findDeviceRequest(deps, input.userCode, { ip: input.ip, accountId: input.account.id })
  if (found.state !== 'pending') throw new DeviceRequestGone('request expired or already answered')
  const now = new Date(deps.now() * 1000)
  const a = input.approval
  let set: Partial<typeof deviceAuthorizations.$inferInsert> = { decision: 'denied', decidedAt: now }
  if (a) {
    const approvedScopes = found.scopes.filter((s) => a.scopes.includes(s) && DEVICE_SCOPES.includes(s))
    const durationSec = Object.hasOwn(DEVICE_DURATIONS, a.duration) ? DEVICE_DURATIONS[a.duration as DeviceDuration] : null
    if (!a.confirmed || approvedScopes.length === 0 || durationSec === null) throw new DeviceApprovalIncomplete('approval is incomplete')
    set = { decision: 'approved', decidedAt: now, accountId: input.account.id, approvedScopes, durationSec }
  }
  const rows = await deps.db
    .update(deviceAuthorizations)
    .set(set)
    .where(and(eq(deviceAuthorizations.userCodeHash, sha256(input.userCode)), isNull(deviceAuthorizations.decision), gt(deviceAuthorizations.expiresAt, now)))
    .returning({ h: deviceAuthorizations.deviceCodeHash })
  if (rows.length === 0) throw new DeviceRequestGone('request expired or already answered')
  log.info(a ? 'sign-in approved' : 'sign-in declined', { account: input.account.id })
}

// ---------------------------------------------------------------- Connections (design §18.7.7)

export interface DeviceConnection {
  id: string
  agentName: string | null
  scopes: Scope[]
  connectedAt: Date
  lastUsedAt: Date | null
  expiresAt: Date
}

const activeOf = (accountId: string, now: Date) =>
  and(eq(oauthGrants.accountId, accountId), eq(oauthGrants.kind, 'device'), isNull(oauthGrants.revokedAt), gt(oauthGrants.expiresAt, now))

/** One entry per connection, never grouped by name: anyone can use the same name. Newest first. */
export async function listDeviceConnections(db: Db, accountId: string, now: Date): Promise<DeviceConnection[]> {
  const rows = await db.select().from(oauthGrants).where(activeOf(accountId, now)).orderBy(sql`${oauthGrants.createdAt} DESC`)
  return rows.map((g) => ({
    id: g.id,
    agentName: g.agentName,
    scopes: sortScopes(g.scopes.filter(isScope)),
    connectedAt: g.createdAt,
    lastUsedAt: g.lastUsedAt,
    expiresAt: g.expiresAt!,
  }))
}

/** Ends one of the account's own device connections, or all of them. Returns how many ended. */
export async function disconnectDevice(db: Db, account: Pick<Account, 'id' | 'subjectId'>, which: { grantId: string } | 'all', now: Date): Promise<number> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: oauthGrants.id })
      .from(oauthGrants)
      .where(which === 'all' ? activeOf(account.id, now) : and(activeOf(account.id, now), eq(oauthGrants.id, which.grantId)))
    let n = 0
    for (const { id } of rows) if (await revokeGrant(tx, id, 'user_disconnected', now, { type: 'user', id: account.id })) n++
    if (n > 0) {
      await recordAudit(tx, {
        type: 'agent.disconnected',
        subjectId: account.subjectId,
        actor: { type: 'user', id: account.id },
        target: { type: 'client', id: DEVICE_CLIENT_ID },
        metadata: { grants: n },
        at: now,
      })
    }
    return n
  })
}
