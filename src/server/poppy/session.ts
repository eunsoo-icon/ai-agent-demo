import 'server-only'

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

import { ApiError } from '@/server/http/errors'

import type { AgentKeyResolver } from './agentKeys'

// Verifies a Poppy-Session header (spec §5.2, §5.3; design §3.2 steps 2-8).
// The order and checks come from the P0 prototype, which matched the spec (design §14.1).

export interface VerifiedSessionJwt {
  clientId: string
  sid: string
  userId: string
  agentId?: string
  jti: string
  iat: number
}

export interface PoppyRequestLine {
  method: string
  url: string
}

/** Remembers used `(client_id, jti)` pairs across every instance (design §11.3). */
export interface ReplayStore {
  /** Records the pair; returns false if it was already recorded. */
  use(clientId: string, jti: string, expiresAtSec: number, nowSec: number): Promise<boolean>
}

export interface SessionVerifyOptions {
  /** Company identifier (= issuer), compared character for character with `aud`. */
  audience: string
  /** Public origin; `htu` is compared against it, never against the internal Host. */
  publicOrigin: string
  keys: AgentKeyResolver
  replay: ReplayStore
  delegationCache?: DelegationCache
  /** Current time in Unix seconds. */
  now?: () => number
  /** Acceptance window for `iat` (spec §5.3 "such as one minute"). */
  maxAgeSec?: number
  /** How far in the future `iat` may be. */
  clockSkewSec?: number
}

export const SESSION_MAX_AGE_SEC = 60
export const SESSION_CLOCK_SKEW_SEC = 30
const DELEGATION_ALGS = ['ES256', 'PS384']
const MAX_DELEGATION_LIFETIME_SEC = 24 * 60 * 60
const RSA_MIN_BITS = 2048
const RSA_MAX_BITS = 4096
// A delegation carries no User ID, Agent ID or audience (spec §5.2).
const FORBIDDEN_DELEGATION_CLAIMS = ['sub', 'agent_id', 'aud']
const PRIVATE_JWK_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'k']

function fail(message: string): never {
  throw new ApiError('invalid_session', message)
}

function nonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0
}

async function sha256Base64url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return base64url.encode(new Uint8Array(digest))
}

/** Modulus size of an RSA JWK in bits. */
export function rsaModulusBits(jwk: JWK): number {
  if (!nonEmptyString(jwk.n)) return 0
  const n = base64url.decode(jwk.n)
  let i = 0
  while (i < n.length && n[i] === 0) i++
  if (i === n.length) return 0
  return (n.length - i - 1) * 8 + (32 - Math.clz32(n[i]))
}

interface VerifiedDelegation {
  delegatedJwk: JWK
  thumbprint: string
  exp: number
}

/**
 * Verified delegations by SHA-256 of the whole delegation string, until they expire (spec §5.2 MAY;
 * the guide keys on the full hash, not the jti). Per instance; correctness never depends on it.
 */
export class DelegationCache {
  private entries = new Map<string, VerifiedDelegation>()

  constructor(private readonly maxEntries = 1_000) {}

  get(hash: string, nowSec: number): VerifiedDelegation | undefined {
    const e = this.entries.get(hash)
    if (!e) return undefined
    if (e.exp <= nowSec) {
      this.entries.delete(hash)
      return undefined
    }
    return e
  }

  set(hash: string, value: VerifiedDelegation) {
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value
      if (oldest !== undefined) this.entries.delete(oldest)
    }
    this.entries.set(hash, value)
  }
}

function expectedHtu(publicOrigin: string, requestUrl: string): string {
  return `${new URL(publicOrigin).origin}${new URL(requestUrl).pathname}`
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

async function verifyDelegation(
  delegationJwt: string,
  clientId: string,
  now: number,
  keys: AgentKeyResolver,
): Promise<VerifiedDelegation> {
  let dlgHeader: ReturnType<typeof decodeProtectedHeader>
  try {
    dlgHeader = decodeProtectedHeader(delegationJwt)
  } catch {
    fail('malformed delegation')
  }
  if (!nonEmptyString(dlgHeader.alg) || !DELEGATION_ALGS.includes(dlgHeader.alg)) fail('delegation alg not allowed')
  if (!nonEmptyString(dlgHeader.kid)) fail('delegation has no kid')

  const agentJwk = await keys.key(clientId, dlgHeader.kid)
  if (dlgHeader.alg === 'PS384') {
    if (agentJwk.kty !== 'RSA') fail('PS384 delegation needs an RSA key')
    const bits = rsaModulusBits(agentJwk)
    if (bits < RSA_MIN_BITS || bits > RSA_MAX_BITS) fail('RSA key size must be 2048 to 4096 bits')
  }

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

  return { delegatedJwk, thumbprint: await calculateJwkThumbprint(delegatedJwk, 'sha256'), exp: dlg.exp! }
}

export async function verifySessionJwt(
  sessionJwt: string,
  request: PoppyRequestLine,
  accessToken: string | null,
  opts: SessionVerifyOptions,
): Promise<VerifiedSessionJwt> {
  const now = (opts.now ?? (() => Math.floor(Date.now() / 1000)))()
  const maxAge = opts.maxAgeSec ?? SESSION_MAX_AGE_SEC
  const skew = opts.clockSkewSec ?? SESSION_CLOCK_SKEW_SEC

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
  // A Session JWT signed directly by a jwks_uri key (no delegation) is invalid (spec §5.2).
  const delegationJwt = header.poppy_dlg
  if (!nonEmptyString(delegationJwt)) fail('Session JWT has no delegation')
  if (!nonEmptyString(unverifiedIss)) fail('Session JWT has no iss')
  const clientId = unverifiedIss

  // Delegation, from cache when this exact delegation already verified on this instance.
  const dlgHash = await sha256Base64url(delegationJwt)
  let delegation = opts.delegationCache?.get(dlgHash, now)
  if (!delegation) {
    delegation = await verifyDelegation(delegationJwt, clientId, now, opts.keys)
    opts.delegationCache?.set(dlgHash, delegation)
  }

  if (header.kid !== delegation.thumbprint) fail('Session JWT kid is not the delegated key thumbprint')

  let claims: JWTPayload
  try {
    const key = await importJWK(delegation.delegatedJwk, 'ES256')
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

  if (claims.iss !== clientId) fail('Session iss changed after verification')
  if (claims.aud !== opts.audience) fail('Session aud does not match this company')
  if (!nonEmptyString(claims.sid)) fail('sid missing')
  if (!nonEmptyString(claims.sub)) fail('sub missing')
  if (!nonEmptyString(claims.jti)) fail('jti missing')
  if (claims.htm !== request.method.toUpperCase()) fail('htm does not match request method')
  if (normalizeHtu(claims.htu) !== expectedHtu(opts.publicOrigin, request.url)) fail('htu does not match request URL')
  const iat = claims.iat!
  if (now - iat > maxAge) fail('Session JWT too old')
  if (iat - now > skew) fail('Session JWT iat is in the future')

  // Access token binding (spec §5.3 check 3). Which client the token was issued to is checked by
  // the caller, which owns the token store.
  if (accessToken) {
    if (claims.ath !== (await sha256Base64url(accessToken))) fail('ath does not match access token')
  } else if (claims.ath !== undefined) {
    fail('ath present without an access token')
  }

  // Replay (spec §5.3 MAY, applied; design §3.2 step 8). Kept until iat + window + skew.
  if (!(await opts.replay.use(clientId, claims.jti, iat + maxAge + skew, now))) fail('jti reused')

  return {
    clientId,
    sid: claims.sid,
    userId: claims.sub,
    agentId: nonEmptyString(claims.agent_id) ? claims.agent_id : undefined,
    jti: claims.jti,
    iat,
  }
}
