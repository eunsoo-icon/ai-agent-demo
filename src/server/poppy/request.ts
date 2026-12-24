import 'server-only'

import { createHash } from 'node:crypto'

import { LIMITS } from '../../../config/limits'

import type { Db } from '@/server/db/client'
import { ApiError } from '@/server/http/errors'
import { noteCaller } from '@/server/ops/caller'
import { enforce } from '@/server/ratelimit/limiter'

import type { AgentKeyResolver } from './agentKeys'
import { type DelegationCache, verifySessionJwt } from './session'
import {
  assertClientAllowed,
  bindSessionAccount,
  findOrStartSession,
  PgReplayStore,
  rememberClient,
  type SessionRecord,
} from './stores'

// The one place agent requests are verified (design §3.2; guide: Verifying the Session header).
// Handlers receive only the verified result, never raw claims.

export interface AccessTokenInfo {
  grantId: string
  clientId: string
  accountId: string
  scopes: string[]
}

/** Access token lookup (src/server/oauth/tokens.ts). */
export interface AccessTokenStore {
  /** Tokens from Poppy sign-in. */
  lookup(token: string, nowSec: number): Promise<AccessTokenInfo | null>
  /** Tokens of device connections (design §18.7.3). */
  lookupDevice(token: string, nowSec: number): Promise<AccessTokenInfo | null>
}

export interface PoppyDeps {
  db: Db
  publicOrigin: string
  /** Company identifier = issuer (design §3.1). */
  companyId: string
  keys: AgentKeyResolver
  delegationCache?: DelegationCache
  tokens?: AccessTokenStore
  /** Current time in Unix seconds. */
  now: () => number
}

export interface VerifiedPoppy {
  clientId: string
  sid: string
  userId: string
  agentId?: string
  session: SessionRecord
  token?: AccessTokenInfo
}

const VERSION = /^(\d+)\.(\d+)$/
const SUPPORTED_MAJOR = 1
// Credentials must never travel in a URL (spec §5.6, design §10.1.1).
const CREDENTIAL_QUERY_PARAMS = ['access_token', 'poppy_session', 'session', 'token']

/** Client network address: first X-Forwarded-For entry (set by Vercel), else a shared bucket. */
export function clientIp(request: Request): string {
  return clientIpFromHeaders(request.headers)
}

/** Same as clientIp, for Server Actions that only have `headers()`. */
export function clientIpFromHeaders(headers: Headers): string {
  const xff = headers.get('x-forwarded-for')
  const first = xff?.split(',')[0]?.trim()
  return first || 'unknown'
}

/** Counter key for a network address: SHA-256, first 16 bytes, never the raw IP (design §12.1). */
export function ipKey(ip: string): string {
  return createHash('sha256').update(`ip\n${ip}`).digest('base64url').slice(0, 22)
}

/** Counter key for a Poppy User ID: hashed so raw IDs do not sit in the counters table. */
function userKey(clientId: string, userId: string): string {
  return createHash('sha256').update(`${clientId}\n${userId}`).digest('base64url').slice(0, 22)
}

export function assertNoUrlCredentials(request: Request): void {
  const { searchParams } = new URL(request.url)
  if (CREDENTIAL_QUERY_PARAMS.some((p) => searchParams.has(p))) {
    throw new ApiError('invalid_request', 'credentials must not be sent in the URL')
  }
}

export interface VerifyRequestOptions {
  /** True when handling depends on Session claims (spec §5.3): a missing header is then rejected. */
  requireSession: boolean
}

/**
 * Verifies the Poppy headers of an agent request. Returns null for a request without a Session
 * header on an endpoint that does not need one; throws ApiError otherwise.
 */
export async function verifyPoppyRequest(
  request: Request,
  deps: PoppyDeps,
  opts: VerifyRequestOptions,
): Promise<VerifiedPoppy | null> {
  const now = deps.now()
  await enforce(deps.db, LIMITS.unverifiedPerIp, ipKey(clientIp(request)), now)

  assertNoUrlCredentials(request)

  const sessionJwt = request.headers.get('poppy-session')
  if (!sessionJwt) {
    if (opts.requireSession) throw new ApiError('invalid_session', `Poppy-Session header is required. Agents that do not support Poppy: see ${deps.publicOrigin}/docs/agents`)
    return null
  }

  // Poppy-Version (spec §3.4): major.minor, compatible when the major is the same.
  const version = request.headers.get('poppy-version')
  const m = version ? VERSION.exec(version) : null
  if (!m || Number(m[1]) !== SUPPORTED_MAJOR) {
    throw new ApiError('version_unsupported', 'Poppy-Version must be 1.x')
  }

  let accessToken: string | null = null
  const authorization = request.headers.get('authorization')
  if (authorization) {
    const a = /^(\S+)\s+(\S+)$/.exec(authorization)
    // We issue only Bearer tokens; DPoP-bound ones cannot be ours (design §3.2 step 7).
    if (!a || a[1].toLowerCase() !== 'bearer') throw new ApiError('invalid_token', 'only Bearer access tokens are accepted')
    accessToken = a[2]
  }

  const verified = await verifySessionJwt(
    sessionJwt,
    { method: request.method, url: request.url },
    accessToken,
    {
      audience: deps.companyId,
      publicOrigin: deps.publicOrigin,
      keys: deps.keys,
      replay: new PgReplayStore(deps.db),
      delegationCache: deps.delegationCache,
      now: () => now,
    },
  )

  // Agent counters only after the signature verified (guide: Rate limits; T-04-b).
  await enforce(deps.db, LIMITS.verifiedPerClient, verified.clientId, now)
  await enforce(deps.db, LIMITS.verifiedPerClientUser, userKey(verified.clientId, verified.userId), now)
  await assertClientAllowed(deps.db, verified.clientId)

  let token: AccessTokenInfo | undefined
  if (accessToken) {
    const info = deps.tokens ? await deps.tokens.lookup(accessToken, now) : null
    if (!info) throw new ApiError('invalid_token', 'the access token is expired, revoked, or invalid')
    // Spec §5.3 check 3: the token must have been issued to the Session's client.
    if (info.clientId !== verified.clientId) throw new ApiError('invalid_token', 'the access token was issued to another client')
    token = info
  }

  const session = await findOrStartSession(deps.db, verified, now, async () => {
    await enforce(deps.db, LIMITS.newSessionsPerClient, verified.clientId, now)
    const doc = await deps.keys.document(verified.clientId)
    await rememberClient(deps.db, verified.clientId, { name: doc.clientName, logoUri: doc.logoUri })
  })
  if (token) {
    // A Session is signed in on each request carrying a token (spec §5.4). One account per Session:
    // a token for another account ends it (spec §5.4 MAY, design §3.2 step 9).
    await bindSessionAccount(deps.db, verified, session, token.accountId, now)
    await enforce(deps.db, LIMITS.accountApiPerAccount, token.accountId, now)
  }

  noteCaller(request, verified.clientId, token?.accountId ?? null)
  return {
    clientId: verified.clientId,
    sid: verified.sid,
    userId: verified.userId,
    agentId: verified.agentId,
    session,
    token,
  }
}
