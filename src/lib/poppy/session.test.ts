import { beforeEach, describe, expect, it } from 'vitest'
import { base64url, calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose'

import { clearAgentKeyCache, type FetchJson } from './clientMetadata'
import { PoppyError } from './errors'
import { ReplayCache, verifyPoppySession, type VerifyOptions } from './session'

const CLIENT_ID = 'https://agent.example/client.json'
const JWKS_URI = 'https://agent.example/jwks.json'
const AUD = 'https://quest.example'
const NOW = 1_800_000_000
const REQ = { method: 'GET', url: 'http://internal:3000/api/v1/quests?x=1' }
const HTU = 'https://quest.example/api/v1/quests'

type Keys = Awaited<ReturnType<typeof generateKeyPair>>

let rootKeys: Keys
let rootPub: JWK
let delegatedKeys: Keys
let delegatedPub: JWK
let metadata: Record<string, unknown>
let jwks: { keys: JWK[] }

const fetchJson: FetchJson = async (url) => {
  if (url === CLIENT_ID) return metadata
  if (url === JWKS_URI) return jwks
  throw new Error(`unexpected fetch ${url}`)
}

function opts(extra: Partial<VerifyOptions> = {}): VerifyOptions {
  return {
    audience: AUD,
    publicOrigin: 'https://quest.example',
    fetchJson,
    now: () => NOW,
    replay: new ReplayCache(),
    ...extra,
  }
}

async function makeDelegation(
  over: { payload?: Record<string, unknown>; kid?: string; iat?: number; exp?: number; signWith?: Keys; iss?: string } = {},
) {
  const iat = over.iat ?? NOW - 3600
  return new SignJWT({ cnf: { jwk: delegatedPub }, ...over.payload })
    .setProtectedHeader({ alg: 'ES256', typ: 'poppy-delegation+jwt', kid: over.kid ?? 'root-1' })
    .setIssuer(over.iss ?? CLIENT_ID)
    .setIssuedAt(iat)
    .setExpirationTime(over.exp ?? iat + 6 * 3600)
    .setJti('dlg-1')
    .sign((over.signWith ?? rootKeys).privateKey)
}

async function makeSession(
  over: {
    claims?: Record<string, unknown>
    header?: Record<string, unknown>
    dlg?: string | null
    signWith?: Keys
    iat?: number
    aud?: string
  } = {},
) {
  const dlg = over.dlg === undefined ? await makeDelegation() : over.dlg
  const header: Record<string, unknown> = {
    alg: 'ES256',
    typ: 'poppy-session+jwt',
    kid: await calculateJwkThumbprint(delegatedPub, 'sha256'),
    ...(dlg === null ? {} : { poppy_dlg: dlg }),
    ...over.header,
  }
  return new SignJWT({ sid: 'sess-1', sub: 'user-abc', htm: 'GET', htu: HTU, jti: crypto.randomUUID(), ...over.claims })
    .setProtectedHeader(header as never)
    .setIssuer(CLIENT_ID)
    .setAudience(over.aud ?? AUD)
    .setIssuedAt(over.iat ?? NOW - 5)
    .sign((over.signWith ?? delegatedKeys).privateKey)
}

async function expectInvalid(p: Promise<unknown>, message: RegExp) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(PoppyError)
  expect((err as PoppyError).code).toBe('invalid_session')
  expect((err as PoppyError).message).toMatch(message)
}

beforeEach(async () => {
  clearAgentKeyCache()
  rootKeys = await generateKeyPair('ES256', { extractable: true })
  rootPub = { ...(await exportJWK(rootKeys.publicKey)), kid: 'root-1' }
  delegatedKeys = await generateKeyPair('ES256', { extractable: true })
  delegatedPub = await exportJWK(delegatedKeys.publicKey)
  metadata = { client_id: CLIENT_ID, jwks_uri: JWKS_URI, client_name: 'Test Agent' }
  jwks = { keys: [rootPub] }
})

describe('verifyPoppySession', () => {
  it('accepts a valid delegated Session JWT', async () => {
    const session = await verifyPoppySession(await makeSession(), REQ, null, opts())
    expect(session).toEqual({ clientId: CLIENT_ID, sessionId: 'sess-1', userId: 'user-abc', agentId: undefined })
  })

  it('rejects a Session JWT without delegation (signed by the jwks key directly)', async () => {
    const jwt = await makeSession({ dlg: null, signWith: rootKeys })
    await expectInvalid(verifyPoppySession(jwt, REQ, null, opts()), /no delegation/)
  })

  it('rejects a delegation signed by a key not in jwks', async () => {
    const other = await generateKeyPair('ES256', { extractable: true })
    const jwt = await makeSession({ dlg: await makeDelegation({ signWith: other }) })
    await expectInvalid(verifyPoppySession(jwt, REQ, null, opts()), /delegation signature/)
  })

  it('rejects an unknown delegation kid', async () => {
    const jwt = await makeSession({ dlg: await makeDelegation({ kid: 'nope' }) })
    await expectInvalid(verifyPoppySession(jwt, REQ, null, opts()), /no jwks key/)
  })

  it('rejects an expired delegation', async () => {
    const jwt = await makeSession({ dlg: await makeDelegation({ iat: NOW - 7200, exp: NOW - 10 }) })
    await expectInvalid(verifyPoppySession(jwt, REQ, null, opts()), /delegation signature or claims/)
  })

  it('rejects a delegation living longer than 24h', async () => {
    const jwt = await makeSession({ dlg: await makeDelegation({ iat: NOW - 60, exp: NOW - 60 + 25 * 3600 }) })
    await expectInvalid(verifyPoppySession(jwt, REQ, null, opts()), /over 24h/)
  })

  it('rejects a delegation that carries a User ID', async () => {
    const jwt = await makeSession({ dlg: await makeDelegation({ payload: { sub: 'user-abc' } }) })
    await expectInvalid(verifyPoppySession(jwt, REQ, null, opts()), /must not carry sub/)
  })

  it('rejects a delegation issued for another client_id', async () => {
    const jwt = await makeSession({ dlg: await makeDelegation({ iss: 'https://agent.example/other.json' }) })
    await expectInvalid(verifyPoppySession(jwt, REQ, null, opts()), /delegation iss/)
  })

  it('rejects a Session JWT signed by a key other than cnf.jwk', async () => {
    const other = await generateKeyPair('ES256', { extractable: true })
    const jwt = await makeSession({ signWith: other })
    await expectInvalid(verifyPoppySession(jwt, REQ, null, opts()), /Session JWT signature invalid/)
  })

  it('rejects a kid that is not the delegated key thumbprint', async () => {
    const jwt = await makeSession({ header: { kid: 'something-else' } })
    await expectInvalid(verifyPoppySession(jwt, REQ, null, opts()), /thumbprint/)
  })

  it('rejects client metadata whose client_id differs', async () => {
    metadata = { ...metadata, client_id: 'https://evil.example/client.json' }
    await expectInvalid(verifyPoppySession(await makeSession(), REQ, null, opts()), /client_id mismatch/)
  })

  it('rejects jwks_uri on another domain', async () => {
    metadata = { ...metadata, jwks_uri: 'https://evil.example/jwks.json' }
    await expectInvalid(verifyPoppySession(await makeSession(), REQ, null, opts()), /client_id domain/)
  })

  it('rejects a wrong audience', async () => {
    const jwt = await makeSession({ aud: 'https://other.example' })
    await expectInvalid(verifyPoppySession(jwt, REQ, null, opts()), /aud/)
  })

  it('rejects a method mismatch', async () => {
    const jwt = await makeSession({ claims: { htm: 'POST' } })
    await expectInvalid(verifyPoppySession(jwt, REQ, null, opts()), /htm/)
  })

  it('rejects a URL mismatch but ignores query string', async () => {
    const jwt = await makeSession({ claims: { htu: 'https://quest.example/api/v1/other' } })
    await expectInvalid(verifyPoppySession(jwt, REQ, null, opts()), /htu/)

    const withQuery = await makeSession({ claims: { htu: `${HTU}?y=2` } })
    await expect(verifyPoppySession(withQuery, REQ, null, opts())).resolves.toMatchObject({ userId: 'user-abc' })
  })

  it('rejects a stale or future iat', async () => {
    await expectInvalid(verifyPoppySession(await makeSession({ iat: NOW - 61 }), REQ, null, opts()), /too old/)
    await expectInvalid(verifyPoppySession(await makeSession({ iat: NOW + 31 }), REQ, null, opts()), /future/)
  })

  it('binds the access token through ath', async () => {
    const token = 'access-token-1'
    const ath = base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))))

    await expect(verifyPoppySession(await makeSession({ claims: { ath } }), REQ, token, opts())).resolves.toBeTruthy()
    await expectInvalid(verifyPoppySession(await makeSession({ claims: { ath } }), REQ, 'other-token', opts()), /ath does not match/)
    await expectInvalid(verifyPoppySession(await makeSession({ claims: { ath } }), REQ, null, opts()), /ath present/)
  })

  it('rejects a reused jti', async () => {
    const jwt = await makeSession({ claims: { jti: 'fixed' } })
    const o = opts()
    await verifyPoppySession(jwt, REQ, null, o)
    await expectInvalid(verifyPoppySession(jwt, REQ, null, o), /jti reused/)
  })

  it('picks up a rotated jwks key after a cache miss', async () => {
    await verifyPoppySession(await makeSession(), REQ, null, opts())
    const newRoot = await generateKeyPair('ES256', { extractable: true })
    jwks = { keys: [{ ...(await exportJWK(newRoot.publicKey)), kid: 'root-2' }] }
    const jwt = await makeSession({ dlg: await makeDelegation({ kid: 'root-2', signWith: newRoot }) })
    await expect(verifyPoppySession(jwt, REQ, null, opts())).resolves.toBeTruthy()
  })
})
