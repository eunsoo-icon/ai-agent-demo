import {
  base64url,
  calculateJwkThumbprint,
  decodeJwt,
  decodeProtectedHeader,
  importJWK,
  jwtVerify,
  type JWK,
  type JWTPayload,
} from 'jose'

import { defaultFetchJson, findAgentKey, type FetchJson } from './clientMetadata'
import { PoppyError } from './errors'

// Verifies a Poppy-Session header per Poppy 1.0 spec §5.2–5.3.

export interface PoppySession {
  clientId: string
  sessionId: string
  userId: string
  agentId?: string
}

export interface PoppyRequest {
  method: string
  url: string
}

export interface VerifyOptions {
  /** Company identifier: our issuer, or https://{domain} when there is no issuer. */
  audience: string
  /** Public origin agents use to reach us (htu is compared against it, not the internal URL). */
  publicOrigin: string
  fetchJson?: FetchJson
  /** Current time in Unix seconds. */
  now?: () => number
  /** How old a Session JWT may be. */
  maxAgeSec?: number
  /** How far in the future iat may be (clock skew). */
  clockSkewSec?: number
  replay?: ReplayCache
}

const DELEGATION_ALGS = ['ES256', 'PS384']
const MAX_DELEGATION_LIFETIME_SEC = 24 * 60 * 60
// Claims a delegation must not carry (spec: no User ID, Agent ID or company issuer).
const FORBIDDEN_DELEGATION_CLAIMS = ['sub', 'agent_id', 'aud']
const PRIVATE_JWK_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'k']

function fail(message: string): never {
  throw new PoppyError('invalid_session', message)
}

function nonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0
}

/** Remembers (client_id, jti) pairs until the Session JWT would be too old anyway. */
export class ReplayCache {
  private seen = new Map<string, number>()

  /** Returns false if the pair was already used. */
  use(clientId: string, jti: string, expiresAt: number, now: number): boolean {
    for (const [k, exp] of this.seen) {
      if (exp <= now) this.seen.delete(k)
    }
    const key = `${clientId} ${jti}`
    if (this.seen.has(key)) return false
    this.seen.set(key, expiresAt)
    return true
  }
}

const defaultReplay = new ReplayCache()

async function sha256Base64url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return base64url.encode(new Uint8Array(digest))
}

function expectedHtu(publicOrigin: string, requestUrl: string): string {
  const req = new URL(requestUrl)
  const origin = new URL(publicOrigin)
  return `${origin.origin}${req.pathname}`
}

function normalizeHtu(raw: unknown): string {
  if (!nonEmptyString(raw)) fail('htu missing')
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    fail('htu is not a URL')
  }
  // RFC 9449 §4.3: compare without query and fragment.
  return `${url.origin}${url.pathname}`
}

export async function verifyPoppySession(
  sessionJwt: string,
  request: PoppyRequest,
  accessToken: string | null,
  opts: VerifyOptions,
): Promise<PoppySession> {
  const fetchJson = opts.fetchJson ?? defaultFetchJson
  const now = (opts.now ?? (() => Math.floor(Date.now() / 1000)))()
  const maxAge = opts.maxAgeSec ?? 60
  const skew = opts.clockSkewSec ?? 30
  const replay = opts.replay ?? defaultReplay

  let header: ReturnType<typeof decodeProtectedHeader>
  let unverifiedIss: unknown
  try {
    header = decodeProtectedHeader(sessionJwt)
    unverifiedIss = decodeJwt(sessionJwt).iss
  } catch {
    fail('malformed Session JWT')
  }

  if (header.typ !== 'poppy-session+jwt') fail('wrong Session JWT typ')
  if (header.alg !== 'ES256') fail('Session JWT must use ES256')
  if (!nonEmptyString(header.kid)) fail('Session JWT has no kid')
  // A Session JWT signed directly by a jwks_uri key (no delegation) is invalid.
  const delegationJwt = header.poppy_dlg
  if (!nonEmptyString(delegationJwt)) fail('Session JWT has no delegation')
  if (!nonEmptyString(unverifiedIss)) fail('Session JWT has no iss')
  const clientId = unverifiedIss

  // Step 2: verify the delegation with the agent's published key.
  let dlgHeader: ReturnType<typeof decodeProtectedHeader>
  try {
    dlgHeader = decodeProtectedHeader(delegationJwt)
  } catch {
    fail('malformed delegation')
  }
  if (!nonEmptyString(dlgHeader.alg) || !DELEGATION_ALGS.includes(dlgHeader.alg)) {
    fail('delegation alg not allowed')
  }
  if (!nonEmptyString(dlgHeader.kid)) fail('delegation has no kid')

  const agentJwk = await findAgentKey(clientId, dlgHeader.kid, fetchJson)
  let dlg: JWTPayload
  try {
    const key = await importJWK(agentJwk, dlgHeader.alg)
    dlg = (
      await jwtVerify(delegationJwt, key, {
        typ: 'poppy-delegation+jwt',
        algorithms: DELEGATION_ALGS,
        currentDate: new Date(now * 1000),
        requiredClaims: ['iss', 'iat', 'exp', 'jti'],
      })
    ).payload
  } catch {
    fail('delegation signature or claims invalid')
  }
  if (dlg.iss !== clientId) fail('delegation iss does not match Session iss')
  if (dlg.exp! - dlg.iat! > MAX_DELEGATION_LIFETIME_SEC) fail('delegation lifetime over 24h')
  for (const claim of FORBIDDEN_DELEGATION_CLAIMS) {
    if (claim in dlg) fail(`delegation must not carry ${claim}`)
  }
  const cnf = dlg.cnf as { jwk?: JWK } | undefined
  const delegatedJwk = cnf?.jwk
  if (!delegatedJwk || typeof delegatedJwk !== 'object') fail('delegation has no cnf.jwk')
  if (PRIVATE_JWK_MEMBERS.some((m) => m in delegatedJwk)) fail('cnf.jwk contains private key material')
  if (delegatedJwk.kty !== 'EC' || delegatedJwk.crv !== 'P-256') fail('cnf.jwk must be a P-256 key')

  // Step 3: verify the Session JWT with the delegated key.
  const thumbprint = await calculateJwkThumbprint(delegatedJwk, 'sha256')
  if (header.kid !== thumbprint) fail('Session JWT kid is not the delegated key thumbprint')

  let claims: JWTPayload
  try {
    const key = await importJWK(delegatedJwk, 'ES256')
    claims = (
      await jwtVerify(sessionJwt, key, {
        typ: 'poppy-session+jwt',
        algorithms: ['ES256'],
        currentDate: new Date(now * 1000),
        requiredClaims: ['iss', 'aud', 'iat', 'jti'],
      })
    ).payload
  } catch {
    fail('Session JWT signature invalid')
  }

  // Step 4: claims.
  if (claims.iss !== clientId) fail('Session iss changed after verification')
  if (claims.aud !== opts.audience) fail('Session aud does not match this company')
  if (!nonEmptyString(claims.sid)) fail('sid missing')
  if (!nonEmptyString(claims.sub)) fail('sub missing')
  if (!nonEmptyString(claims.jti)) fail('jti missing')
  if (claims.htm !== request.method.toUpperCase()) fail('htm does not match request method')
  if (normalizeHtu(claims.htu) !== expectedHtu(opts.publicOrigin, request.url)) {
    fail('htu does not match request URL')
  }
  const iat = claims.iat!
  if (now - iat > maxAge) fail('Session JWT too old')
  if (iat - now > skew) fail('Session JWT iat is in the future')

  // Step 5: access token binding.
  if (accessToken) {
    if (claims.ath !== (await sha256Base64url(accessToken))) fail('ath does not match access token')
  } else if (claims.ath !== undefined) {
    fail('ath present without an access token')
  }

  if (!replay.use(clientId, claims.jti, iat + maxAge, now)) fail('jti reused')

  return {
    clientId,
    sessionId: claims.sid,
    userId: claims.sub,
    agentId: nonEmptyString(claims.agent_id) ? claims.agent_id : undefined,
  }
}
