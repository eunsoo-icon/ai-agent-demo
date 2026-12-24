import { and, eq, like } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { LIMITS } from '../../../config/limits'

import { poppyClients, poppySessions, rateLimitCounters } from '@/server/db/schema'
import { ApiError } from '@/server/http/errors'
import { AgentKeyResolver } from '@/server/poppy/agentKeys'
import { ipKey, verifyPoppyRequest, type PoppyDeps } from '@/server/poppy/request'
import { DelegationCache } from '@/server/poppy/session'

import { FakeAgent } from '../../fake-agent/agent'
import { createTestAccount } from '../../helpers/accounts'
import { createTestDb, type TestDb } from '../../helpers/db'

// verifyPoppyRequest against Postgres (design §3.2 steps 1-10, §11.2, §11.3).

const ORIGIN = 'https://quest.example'
const URL_ = `${ORIGIN}/api/v1/quests`
const NOW = 1_800_000_000

let t: TestDb
let agent: FakeAgent
let now: number

/** One function instance: its own key resolver and delegation cache, the shared database. */
function instance(): PoppyDeps {
  return {
    db: t.db,
    publicOrigin: ORIGIN,
    companyId: ORIGIN,
    keys: new AgentKeyResolver(agent.fetchJson, () => now),
    delegationCache: new DelegationCache(),
    now: () => now,
  }
}

const signed = (o: Parameters<FakeAgent['request']>[2] = {}) => agent.request(URL_, ORIGIN, o)

async function code(p: Promise<unknown>): Promise<string> {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  )
  if (!(e instanceof ApiError)) throw new Error(`expected ApiError, got ${String(e)}`)
  return e.code
}

beforeEach(async () => {
  t = await createTestDb()
  now = NOW
  agent = await FakeAgent.create()
  agent.now = () => now
})

afterEach(async () => {
  await t.close()
})

describe('Session header presence and version', () => {
  it('lets a request without Poppy-Session through when the endpoint uses no Session claims', async () => {
    expect(await verifyPoppyRequest(new Request(URL_), instance(), { requireSession: false })).toBeNull()
  })

  it('rejects a request without Poppy-Session when the endpoint needs Session claims', async () => {
    expect(await code(verifyPoppyRequest(new Request(URL_), instance(), { requireSession: true }))).toBe('invalid_session')
  })

  it.each([null, '2.0', '1.foo', '1', 'v1.0', '1.0.0'])('rejects Poppy-Version %s with version_unsupported', async (version) => {
    expect(await code(verifyPoppyRequest(await signed({ version }), instance(), { requireSession: false }))).toBe(
      'version_unsupported',
    )
  })

  it('accepts any 1.x minor version', async () => {
    const v = await verifyPoppyRequest(await signed({ version: '1.3' }), instance(), { requireSession: false })
    expect(v?.clientId).toBe(agent.clientId)
  })

  it('verifies a header that is present even when the endpoint does not need it', async () => {
    const req = await signed({ aud: 'https://other.example' })
    expect(await code(verifyPoppyRequest(req, instance(), { requireSession: false }))).toBe('invalid_session')
  })
})

describe('credentials', () => {
  it('rejects the DPoP scheme with invalid_token', async () => {
    const req = await signed({ accessToken: 'tok' })
    const headers = new Headers(req.headers)
    headers.set('Authorization', 'DPoP tok')
    // A store that would accept the token, so only the scheme check can refuse it.
    const deps = { ...instance(), tokens: { lookup: async () => ({ clientId: agent.clientId, accountId: 'a', scopes: [], grantId: 'g' }), lookupDevice: async () => null } }
    expect(await code(verifyPoppyRequest(new Request(req, { headers }), deps, { requireSession: true }))).toBe('invalid_token')
  })

  it('accepts the same token under the Bearer scheme', async () => {
    const account = await createTestAccount(t.db, 'bearer')
    const deps = { ...instance(), tokens: { lookup: async () => ({ clientId: agent.clientId, accountId: account.id, scopes: [], grantId: 'g' }), lookupDevice: async () => null } }
    const v = await verifyPoppyRequest(await signed({ accessToken: 'tok' }), deps, { requireSession: true })
    expect(v?.token?.clientId).toBe(agent.clientId)
  })

  it('rejects a Bearer token it did not issue with invalid_token', async () => {
    expect(await code(verifyPoppyRequest(await signed({ accessToken: 'tok' }), instance(), { requireSession: true }))).toBe(
      'invalid_token',
    )
  })

  it('rejects a token issued to another client', async () => {
    const deps = { ...instance(), tokens: { lookup: async () => ({ clientId: 'https://other.example/a.json', accountId: 'a', scopes: [], grantId: 'g' }), lookupDevice: async () => null } }
    expect(await code(verifyPoppyRequest(await signed({ accessToken: 'tok' }), deps, { requireSession: true }))).toBe('invalid_token')
  })

  it('accepts a token issued to the same client', async () => {
    const account = await createTestAccount(t.db, 'same-client')
    const info = { clientId: agent.clientId, accountId: account.id, scopes: ['quests:read'], grantId: 'g' }
    const deps = { ...instance(), tokens: { lookup: async () => info, lookupDevice: async () => null } }
    const v = await verifyPoppyRequest(await signed({ accessToken: 'tok' }), deps, { requireSession: true })
    expect(v?.token).toEqual(info)
  })

  it('rejects credentials in the URL', async () => {
    const req = await agent.request(`${URL_}?access_token=abc`, ORIGIN)
    expect(await code(verifyPoppyRequest(req, instance(), { requireSession: false }))).toBe('invalid_request')
  })
})

describe('replay (T-05-a)', () => {
  it('rejects the same Session JWT twice on one instance', async () => {
    const deps = instance()
    const req = await signed({ jti: 'fixed-jti' })
    await verifyPoppyRequest(req.clone(), deps, { requireSession: true })
    expect(await code(verifyPoppyRequest(req, deps, { requireSession: true }))).toBe('invalid_session')
  })

  it('rejects the same Session JWT sent to a second instance', async () => {
    const req = await signed({ jti: 'fixed-jti' })
    await verifyPoppyRequest(req.clone(), instance(), { requireSession: true })
    expect(await code(verifyPoppyRequest(req, instance(), { requireSession: true }))).toBe('invalid_session')
  })
})

describe('Sessions', () => {
  it('starts a Session on first use and remembers the agent', async () => {
    const v = await verifyPoppyRequest(await signed({ sid: 's-1', userId: 'u-1', agentId: 'ag' }), instance(), { requireSession: true })
    expect(v?.session.created).toBe(true)
    const [row] = await t.db.select().from(poppySessions)
    expect(row).toMatchObject({ clientId: agent.clientId, sid: 's-1', poppyUserId: 'u-1', agentId: 'ag' })
    const [client] = await t.db.select().from(poppyClients)
    expect(client).toMatchObject({ clientId: agent.clientId, displayName: 'Fake Agent', blocked: false })
  })

  it('continues an existing Session', async () => {
    await verifyPoppyRequest(await signed({ sid: 's-1' }), instance(), { requireSession: true })
    const v = await verifyPoppyRequest(await signed({ sid: 's-1' }), instance(), { requireSession: true })
    expect(v?.session.created).toBe(false)
  })

  it('rejects a later Session JWT with another User ID or Agent ID', async () => {
    await verifyPoppyRequest(await signed({ sid: 's-1', userId: 'u-1', agentId: 'ag' }), instance(), { requireSession: true })
    expect(await code(verifyPoppyRequest(await signed({ sid: 's-1', userId: 'u-2', agentId: 'ag' }), instance(), { requireSession: true }))).toBe(
      'invalid_session',
    )
    expect(await code(verifyPoppyRequest(await signed({ sid: 's-1', userId: 'u-1' }), instance(), { requireSession: true }))).toBe(
      'invalid_session',
    )
  })

  it('answers an ended Session with session_ended', async () => {
    await verifyPoppyRequest(await signed({ sid: 's-1' }), instance(), { requireSession: true })
    await t.db.update(poppySessions).set({ endedAt: new Date(NOW * 1000) })
    expect(await code(verifyPoppyRequest(await signed({ sid: 's-1' }), instance(), { requireSession: true }))).toBe('session_ended')
  })

  it('refuses a blocked agent with invalid_session', async () => {
    await t.db.insert(poppyClients).values({ clientId: agent.clientId, blocked: true })
    expect(await code(verifyPoppyRequest(await signed(), instance(), { requireSession: false }))).toBe('invalid_session')
  })
})

describe('rate limits (T-04-a, T-04-b)', () => {
  async function seed(name: string, key: string, count: number, windowSec: number) {
    const windowStart = new Date(Math.floor(now / windowSec) * windowSec * 1000)
    await t.db.insert(rateLimitCounters).values({ key: `${name}:${key}`, windowStart, count })
  }

  async function rateLimited(p: Promise<unknown>) {
    const e = await p.then(
      () => null,
      (err: unknown) => err,
    )
    expect(e).toBeInstanceOf(ApiError)
    expect((e as ApiError).code).toBe('rate_limited')
    const retry = (e as ApiError).options.retryAfterSec!
    expect(Number.isInteger(retry)).toBe(true)
    expect(retry).toBeGreaterThanOrEqual(1)
    return e as ApiError
  }

  it('limits unverified requests per network address', async () => {
    const l = LIMITS.unverifiedPerIp
    await seed(l.name, ipKey('203.0.113.9'), l.limit, l.windowSec)
    const req = new Request(URL_, { headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' } })
    const e = await rateLimited(verifyPoppyRequest(req, instance(), { requireSession: false }))
    expect(e.options.headers?.['RateLimit-Policy']).toBe(`"ip";q=${l.limit};w=${l.windowSec}`)
    // Another address is unaffected.
    const other = new Request(URL_, { headers: { 'x-forwarded-for': '198.51.100.7' } })
    expect(await verifyPoppyRequest(other, instance(), { requireSession: false })).toBeNull()
  })

  it('does not store raw network addresses in counter keys (design §12.1)', async () => {
    await verifyPoppyRequest(new Request(URL_, { headers: { 'x-forwarded-for': '192.0.2.44' } }), instance(), { requireSession: false })
    const rows = await t.db.select().from(rateLimitCounters)
    expect(rows).toHaveLength(1)
    expect(rows[0].key).not.toContain('192.0.2.44')
  })

  it('limits verified requests per agent', async () => {
    const l = LIMITS.verifiedPerClient
    await seed(l.name, agent.clientId, l.limit, l.windowSec)
    await rateLimited(verifyPoppyRequest(await signed(), instance(), { requireSession: false }))
  })

  it('limits verified requests per agent user', async () => {
    const l = LIMITS.verifiedPerClientUser
    // The key is a hash of (agent, user), so create it through the real path and then fill it.
    await verifyPoppyRequest(await signed({ userId: 'u-9' }), instance(), { requireSession: false })
    const [row] = await t.db.select().from(rateLimitCounters).where(like(rateLimitCounters.key, `${l.name}:%`))
    await t.db.update(rateLimitCounters).set({ count: l.limit }).where(eq(rateLimitCounters.key, row.key))
    await rateLimited(verifyPoppyRequest(await signed({ userId: 'u-9' }), instance(), { requireSession: false }))
    // A different user of the same agent is unaffected.
    expect(await verifyPoppyRequest(await signed({ userId: 'u-10', sid: 'sess-u10' }), instance(), { requireSession: false })).not.toBeNull()
  })

  it('does not store raw Poppy User IDs in counter keys', async () => {
    await verifyPoppyRequest(await signed({ userId: 'user-secret-id' }), instance(), { requireSession: false })
    const rows = await t.db.select().from(rateLimitCounters)
    expect(rows.map((r) => r.key).join(' ')).not.toContain('user-secret-id')
  })

  it('limits new Sessions per agent but not continued ones', async () => {
    await verifyPoppyRequest(await signed({ sid: 'old' }), instance(), { requireSession: true })
    const l = LIMITS.newSessionsPerClient
    await t.db
      .update(rateLimitCounters)
      .set({ count: l.limit })
      .where(eq(rateLimitCounters.key, `${l.name}:${agent.clientId}`))
    await rateLimited(verifyPoppyRequest(await signed({ sid: 'new' }), instance(), { requireSession: true }))
    expect(await verifyPoppyRequest(await signed({ sid: 'old' }), instance(), { requireSession: true })).not.toBeNull()
  })

  it('counts an agent only after its Session JWT verifies (T-04-b)', async () => {
    for (let i = 0; i < 3; i++) {
      await code(verifyPoppyRequest(await signed({ aud: 'https://other.example' }), instance(), { requireSession: false }))
    }
    const agentRows = await t.db
      .select()
      .from(rateLimitCounters)
      .where(and(eq(rateLimitCounters.key, `${LIMITS.verifiedPerClient.name}:${agent.clientId}`)))
    expect(agentRows).toHaveLength(0)
    // The network-address counter did count them.
    const [ip] = await t.db.select().from(rateLimitCounters).where(like(rateLimitCounters.key, `${LIMITS.unverifiedPerIp.name}:%`))
    expect(ip.count).toBe(3)
  })

  it('opens a new window when the old one ends', async () => {
    const l = LIMITS.unverifiedPerIp
    await seed(l.name, ipKey('unknown'), l.limit, l.windowSec)
    await rateLimited(verifyPoppyRequest(new Request(URL_), instance(), { requireSession: false }))
    now += l.windowSec
    expect(await verifyPoppyRequest(new Request(URL_), instance(), { requireSession: false })).toBeNull()
  })
})
