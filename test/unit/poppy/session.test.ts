import { generateKeyPairSync } from 'node:crypto'

import { exportJWK, generateKeyPair, type JWK } from 'jose'
import { beforeEach, describe, expect, it } from 'vitest'

import { ApiError } from '@/server/http/errors'
import { AgentKeyResolver } from '@/server/poppy/agentKeys'
import type { FetchJson } from '@/server/poppy/safeFetch'
import { DelegationCache, rsaModulusBits, verifySessionJwt, type ReplayStore, type SessionVerifyOptions } from '@/server/poppy/session'

import { FakeAgent, type KeyPair } from '../../fake-agent/agent'

// Session JWT verification (spec §5.2, §5.3; design §3.2). Ported from the P0 prototype's 19 tests
// and extended with the §14.2 fixes.

const AUD = 'https://quest.example'
const NOW = 1_800_000_000
// The internal URL differs from the public origin on purpose: htu is compared with the public one.
const REQ = { method: 'GET', url: 'http://internal:3000/api/v1/quests?x=1' }
const PUBLIC_URL = 'https://quest.example/api/v1/quests'

class MemoryReplay implements ReplayStore {
  seen = new Set<string>()
  async use(clientId: string, jti: string) {
    const k = `${clientId} ${jti}`
    if (this.seen.has(k)) return false
    this.seen.add(k)
    return true
  }
}

let agent: FakeAgent
let metadata: Record<string, unknown>
let jwks: { keys: JWK[] }
let fetches: string[]
let clock: number

const fetchJson: FetchJson = async (url) => {
  fetches.push(url)
  if (url === agent.clientId) return { json: metadata, maxAgeSec: 300 }
  if (url === agent.jwksUri) return { json: jwks, maxAgeSec: 300 }
  throw new Error(`unexpected fetch ${url}`)
}

let keys: AgentKeyResolver

function opts(extra: Partial<SessionVerifyOptions> = {}): SessionVerifyOptions {
  return { audience: AUD, publicOrigin: AUD, keys, replay: new MemoryReplay(), now: () => clock, ...extra }
}

const session = (o: Parameters<FakeAgent['sessionJwt']>[0] extends infer T ? Partial<T> : never = {}) =>
  agent.sessionJwt({ url: PUBLIC_URL, userId: 'user-abc', ...o }, AUD)

async function expectInvalid(p: Promise<unknown>, message: RegExp) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(ApiError)
  expect((err as ApiError).code).toBe('invalid_session')
  expect((err as ApiError).message).toMatch(message)
}

beforeEach(async () => {
  clock = NOW
  agent = await FakeAgent.create({ clientId: 'https://agent.example/client.json' })
  agent.now = () => clock
  metadata = agent.metadata()
  jwks = agent.jwks()
  fetches = []
  keys = new AgentKeyResolver(fetchJson, () => clock)
})

describe('verifySessionJwt', () => {
  it('accepts a valid delegated Session JWT', async () => {
    const v = await verifySessionJwt(await session(), REQ, null, opts())
    expect(v).toMatchObject({ clientId: agent.clientId, sid: 'sess-1', userId: 'user-abc', agentId: undefined })
  })

  it('reports agent_id when present', async () => {
    const v = await verifySessionJwt(await session({ agentId: 'agent-7' }), REQ, null, opts())
    expect(v.agentId).toBe('agent-7')
  })

  it('rejects a Session JWT without delegation (signed by the jwks key directly)', async () => {
    const jwt = await session({ delegation: null, signWith: agent.root })
    await expectInvalid(verifySessionJwt(jwt, REQ, null, opts()), /no delegation/)
  })

  it('rejects a delegation signed by a key not in jwks', async () => {
    const other = (await generateKeyPair('ES256', { extractable: true })) as KeyPair
    const jwt = await session({ delegation: await agent.delegation({ signWith: other }) })
    await expectInvalid(verifySessionJwt(jwt, REQ, null, opts()), /delegation signature/)
  })

  it('rejects an unknown delegation kid', async () => {
    const jwt = await session({ delegation: await agent.delegation({ kid: 'nope' }) })
    await expectInvalid(verifySessionJwt(jwt, REQ, null, opts()), /no published key/)
  })

  it('rejects an expired delegation', async () => {
    const jwt = await session({ delegation: await agent.delegation({ iat: NOW - 7200, exp: NOW - 10 }) })
    await expectInvalid(verifySessionJwt(jwt, REQ, null, opts()), /delegation signature or claims/)
  })

  it('rejects a delegation living longer than 24h', async () => {
    const jwt = await session({ delegation: await agent.delegation({ iat: NOW - 60, exp: NOW - 60 + 25 * 3600 }) })
    await expectInvalid(verifySessionJwt(jwt, REQ, null, opts()), /over 24h/)
  })

  it('rejects a delegation that carries a User ID', async () => {
    const jwt = await session({ delegation: await agent.delegation({ payload: { sub: 'user-abc' } }) })
    await expectInvalid(verifySessionJwt(jwt, REQ, null, opts()), /must not carry sub/)
  })

  it('rejects a delegation issued for another client_id', async () => {
    const jwt = await session({ delegation: await agent.delegation({ iss: 'https://agent.example/other.json' }) })
    await expectInvalid(verifySessionJwt(jwt, REQ, null, opts()), /delegation iss/)
  })

  it('rejects a cnf.jwk with private key material', async () => {
    const priv = await exportJWK(agent.delegated.privateKey)
    const jwt = await session({ delegation: await agent.delegation({ cnfJwk: priv }) })
    await expectInvalid(verifySessionJwt(jwt, REQ, null, opts()), /private key material/)
  })

  it('rejects a Session JWT signed by a key other than cnf.jwk', async () => {
    const other = (await generateKeyPair('ES256', { extractable: true })) as KeyPair
    await expectInvalid(verifySessionJwt(await session({ signWith: other }), REQ, null, opts()), /Session JWT signature invalid/)
  })

  it('rejects a kid that is not the delegated key thumbprint', async () => {
    await expectInvalid(verifySessionJwt(await session({ header: { kid: 'something-else' } }), REQ, null, opts()), /thumbprint/)
  })

  it('rejects client metadata whose client_id differs', async () => {
    metadata = { ...metadata, client_id: 'https://evil.example/client.json' }
    await expectInvalid(verifySessionJwt(await session(), REQ, null, opts()), /client_id does not match/)
  })

  it('rejects jwks_uri on another domain', async () => {
    metadata = { ...metadata, jwks_uri: 'https://evil.example/jwks.json' }
    await expectInvalid(verifySessionJwt(await session(), REQ, null, opts()), /client_id domain/)
  })

  it('rejects a jwks_uri that is not https', async () => {
    metadata = { ...metadata, jwks_uri: 'http://agent.example/jwks.json' }
    await expectInvalid(verifySessionJwt(await session(), REQ, null, opts()), /https/)
  })

  it('rejects a wrong audience', async () => {
    await expectInvalid(verifySessionJwt(await session({ aud: 'https://other.example' }), REQ, null, opts()), /aud/)
  })

  it('compares aud character for character (no trailing slash)', async () => {
    await expectInvalid(verifySessionJwt(await session({ aud: `${AUD}/` }), REQ, null, opts()), /aud/)
  })

  it('rejects a method mismatch', async () => {
    await expectInvalid(verifySessionJwt(await session({ claims: { htm: 'POST' } }), REQ, null, opts()), /htm/)
  })

  it('rejects a URL mismatch but ignores the query string', async () => {
    const jwt = await session({ claims: { htu: 'https://quest.example/api/v1/other' } })
    await expectInvalid(verifySessionJwt(jwt, REQ, null, opts()), /htu/)
    const withQuery = await session({ claims: { htu: `${PUBLIC_URL}?y=2` } })
    await expect(verifySessionJwt(withQuery, REQ, null, opts())).resolves.toMatchObject({ userId: 'user-abc' })
  })

  it('compares htu with the public origin, not the internal host', async () => {
    const jwt = await session({ claims: { htu: 'http://internal:3000/api/v1/quests' } })
    await expectInvalid(verifySessionJwt(jwt, REQ, null, opts()), /htu/)
  })

  it('rejects a stale or future iat', async () => {
    await expectInvalid(verifySessionJwt(await session({ iat: NOW - 61 }), REQ, null, opts()), /too old/)
    await expectInvalid(verifySessionJwt(await session({ iat: NOW + 31 }), REQ, null, opts()), /future/)
    await expect(verifySessionJwt(await session({ iat: NOW - 60 }), REQ, null, opts())).resolves.toBeTruthy()
    await expect(verifySessionJwt(await session({ iat: NOW + 30 }), REQ, null, opts())).resolves.toBeTruthy()
  })

  it('binds the access token through ath', async () => {
    const token = 'access-token-1'
    await expect(verifySessionJwt(await session({ accessToken: token }), REQ, token, opts())).resolves.toBeTruthy()
    await expectInvalid(verifySessionJwt(await session({ accessToken: token }), REQ, 'other-token', opts()), /ath does not match/)
    await expectInvalid(verifySessionJwt(await session({ accessToken: token }), REQ, null, opts()), /ath present/)
  })

  it('rejects a reused jti', async () => {
    const jwt = await session({ jti: 'fixed' })
    const o = opts()
    await verifySessionJwt(jwt, REQ, null, o)
    await expectInvalid(verifySessionJwt(jwt, REQ, null, o), /jti reused/)
  })

  it('picks up a rotated jwks key after a cache miss', async () => {
    await verifySessionJwt(await session(), REQ, null, opts())
    const newRoot = (await generateKeyPair('ES256', { extractable: true })) as KeyPair
    jwks = { keys: [{ ...(await exportJWK(newRoot.publicKey)), kid: 'root-2' }] }
    const jwt = await session({ delegation: await agent.delegation({ kid: 'root-2', signWith: newRoot }) })
    await expect(verifySessionJwt(jwt, REQ, null, opts())).resolves.toBeTruthy()
  })

  it('refetches jwks for an unknown kid at most once per 30 seconds', async () => {
    await verifySessionJwt(await session(), REQ, null, opts())
    const unknown = async () => session({ delegation: await agent.delegation({ kid: 'missing' }) })
    fetches = []
    await expectInvalid(verifySessionJwt(await unknown(), REQ, null, opts()), /no published key/)
    await expectInvalid(verifySessionJwt(await unknown(), REQ, null, opts()), /no published key/)
    expect(fetches.filter((u) => u === agent.jwksUri)).toHaveLength(1)
    clock += 30
    await expectInvalid(verifySessionJwt(await unknown(), REQ, null, opts()), /no published key/)
    expect(fetches.filter((u) => u === agent.jwksUri)).toHaveLength(2)
  })

  it('reuses a verified delegation from the cache, keyed by the whole delegation', async () => {
    const cache = new DelegationCache()
    const dlg = await agent.delegation()
    await verifySessionJwt(await session({ delegation: dlg }), REQ, null, opts({ delegationCache: cache }))
    // A cached delegation needs no key lookup: make every lookup fail and verify again.
    metadata = { ...metadata, client_id: 'https://evil.example/client.json' }
    keys.clear()
    await expect(verifySessionJwt(await session({ delegation: dlg }), REQ, null, opts({ delegationCache: cache }))).resolves.toBeTruthy()
    // A different delegation string is not a cache hit.
    await expectInvalid(verifySessionJwt(await session(), REQ, null, opts({ delegationCache: cache })), /client_id does not match/)
  })

  it('does not use a cached delegation after it expires', async () => {
    const cache = new DelegationCache()
    const dlg = await agent.delegation({ iat: NOW - 60, exp: NOW + 30 })
    await verifySessionJwt(await session({ delegation: dlg }), REQ, null, opts({ delegationCache: cache }))
    clock = NOW + 31
    await expectInvalid(verifySessionJwt(await session({ delegation: dlg, iat: clock }), REQ, null, opts({ delegationCache: cache })), /delegation signature or claims/)
  })
})

describe('PS384 delegations', () => {
  it('accepts a 2048-bit RSA root key', async () => {
    agent = await FakeAgent.create({ clientId: 'https://agent.example/client.json', rootAlg: 'PS384', rsaModulusLength: 2048 })
    agent.now = () => clock
    metadata = agent.metadata()
    jwks = agent.jwks()
    await expect(verifySessionJwt(await session(), REQ, null, opts())).resolves.toBeTruthy()
  })

  it('rejects an RSA root key shorter than 2048 bits before checking the signature', async () => {
    agent = await FakeAgent.create({ clientId: 'https://agent.example/client.json', rootAlg: 'PS384' })
    agent.now = () => clock
    metadata = agent.metadata()
    // jose will not generate keys under 2048 bits, so publish one made by node:crypto.
    const small = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ format: 'jwk' }) as JWK
    jwks = { keys: [...agent.jwks().keys, { ...small, kid: 'rsa-small', alg: 'PS384' }] }
    const jwt = await session({ delegation: await agent.delegation({ kid: 'rsa-small' }) })
    await expectInvalid(verifySessionJwt(jwt, REQ, null, opts()), /2048 to 4096/)
  })

  it('measures RSA modulus size', async () => {
    const k = await generateKeyPair('PS384', { extractable: true, modulusLength: 3072 })
    expect(rsaModulusBits(await exportJWK(k.publicKey))).toBe(3072)
  })
})
