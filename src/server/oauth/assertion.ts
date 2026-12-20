import 'server-only'

import { decodeJwt, decodeProtectedHeader, importJWK, jwtVerify, type JWK, type JWTPayload } from 'jose'

import { ApiError } from '@/server/http/errors'
import type { AgentKeyResolver } from '@/server/poppy/agentKeys'
import { rsaModulusBits, type ReplayStore } from '@/server/poppy/session'

import { OAuthError } from './errors'

// Client authentication at the token and revocation endpoints: private_key_jwt (RFC 7523) with the
// Poppy rules of spec §4.1 (design §3.3.1).

export const CLIENT_ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer'
const ALGS = ['ES256', 'PS384']
/** spec §4.1: MAY reject over 5 minutes, MUST NOT reject 5 minutes or less. */
export const MAX_ASSERTION_LIFETIME_SEC = 300
const CLOCK_SKEW_SEC = 30
const PRIVATE_JWK_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'k']

export interface AssertionOptions {
  /** The issuer string; `aud` must equal it exactly, as a single string. */
  issuer: string
  keys: AgentKeyResolver
  replay: ReplayStore
  now: number
}

function fail(message: string): never {
  throw new OAuthError('invalid_client', message)
}

function keyFits(jwk: JWK, alg: string): boolean {
  if (PRIVATE_JWK_MEMBERS.some((m) => m in jwk)) return false
  if (jwk.alg && jwk.alg !== alg) return false
  if (alg === 'ES256') return jwk.kty === 'EC' && jwk.crv === 'P-256'
  if (jwk.kty !== 'RSA') return false
  const bits = rsaModulusBits(jwk)
  return bits >= 2048 && bits <= 4096
}

/** Verifies the client assertion in a token or revocation request. Returns the client_id. */
export async function verifyClientAssertion(form: URLSearchParams, opts: AssertionOptions): Promise<string> {
  if (form.getAll('client_assertion').length !== 1 || form.getAll('client_assertion_type').length !== 1) {
    fail('client authentication needs exactly one client_assertion and client_assertion_type')
  }
  if (form.get('client_assertion_type') !== CLIENT_ASSERTION_TYPE) fail('unsupported client_assertion_type')
  const assertion = form.get('client_assertion')!

  let header: ReturnType<typeof decodeProtectedHeader>
  let unverified: JWTPayload
  try {
    header = decodeProtectedHeader(assertion)
    unverified = decodeJwt(assertion)
  } catch {
    fail('malformed client assertion')
  }
  const alg = header.alg
  if (typeof alg !== 'string' || !ALGS.includes(alg)) fail('client assertion alg must be ES256 or PS384')
  const clientId = unverified.iss
  if (typeof clientId !== 'string' || !clientId) fail('client assertion has no iss')
  const formClientId = form.get('client_id')
  if (formClientId !== null && formClientId !== clientId) fail('client_id does not match the assertion')

  // Keys from the client's jwks_uri (spec §4.1); kid is optional in RFC 7523, so try each fitting key.
  let candidates: JWK[]
  try {
    if (typeof header.kid === 'string' && header.kid) {
      candidates = [await opts.keys.key(clientId, header.kid)]
    } else {
      candidates = (await opts.keys.document(clientId)).keys
    }
  } catch (err) {
    if (err instanceof ApiError) fail(`client could not be verified: ${err.message}`)
    throw err
  }
  candidates = candidates.filter((k) => keyFits(k, alg))
  if (candidates.length === 0) fail('no usable key for the client assertion (RSA keys must be 2048 to 4096 bits)')

  let claims: JWTPayload | undefined
  for (const jwk of candidates) {
    try {
      const key = await importJWK(jwk, alg)
      claims = (
        await jwtVerify(assertion, key, {
          algorithms: ALGS,
          currentDate: new Date(opts.now * 1000),
          clockTolerance: CLOCK_SKEW_SEC,
          requiredClaims: ['iss', 'sub', 'aud', 'exp', 'iat', 'jti'],
        })
      ).payload
      break
    } catch {
      // try the next key
    }
  }
  if (!claims) fail('client assertion signature or claims invalid')

  if (claims.iss !== clientId || claims.sub !== clientId) fail('client assertion iss and sub must be the client_id')
  // A single string, compared character for character; the token endpoint URL is refused too.
  if (typeof claims.aud !== 'string' || claims.aud !== opts.issuer) fail('client assertion aud must be the issuer')
  if (typeof claims.jti !== 'string' || !claims.jti) fail('client assertion has no jti')
  if (claims.exp! - claims.iat! > MAX_ASSERTION_LIFETIME_SEC) fail('client assertion lasts longer than 5 minutes')
  if (claims.iat! - opts.now > CLOCK_SKEW_SEC) fail('client assertion iat is in the future')

  if (!(await opts.replay.use(clientId, claims.jti, claims.exp! + CLOCK_SKEW_SEC, opts.now))) {
    fail('client assertion jti was already used')
  }
  return clientId
}
