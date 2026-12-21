import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { accounts, apiUsageHourly } from '@/server/db/schema'
import { approveConsent } from '@/server/oauth/consent'
import { hourBucket, recordUsage, usageClass, withUsage } from '@/server/ops/usage'

import { FakeAgent, readCallback, type TokenSet } from '../fake-agent/agent'
import { createTestApp, hostAgents, ORIGIN, type TestApp } from '../helpers/app'

// Requests per hour, agent and subject (FR-OPS-02, design §12.3).

const NOW = Math.floor(new Date('2027-02-01T10:20:00Z').getTime() / 1000)
const SCOPES = ['quests:read', 'profile:read']

let agent: FakeAgent
let app: TestApp
let tasks: (() => Promise<void>)[]

beforeEach(async () => {
  agent = await FakeAgent.create()
  agent.now = () => NOW
  app = await createTestApp(hostAgents(agent), { now: NOW })
  tasks = []
})

afterEach(async () => {
  await app.close()
})

/** The app's own router, counted the way the route files count, with `after()` replaced by a queue. */
function counted(route: string) {
  return withUsage(route, (r: Request) => app.fetch(r), () => app.deps, (t) => tasks.push(t))
}
async function flush() {
  for (const t of tasks.splice(0)) await t()
}

async function signIn(): Promise<TokenSet> {
  const { verifier, challenge } = await FakeAgent.pkce()
  const state = 'st-usage'
  const res = await app.fetch(new Request(agent.authorizeUrl(ORIGIN, { scopes: SCOPES, state, challenge })))
  const requestId = new URL(res.headers.get('location')!).searchParams.get('request')!
  const location = await approveConsent(app.deps, {
    requestId,
    session: await app.webSignIn('alice'),
    approvedScopes: SCOPES,
    ip: '203.0.113.9',
    delegationAgreed: true,
  })
  const cb = readCallback(location, { issuer: ORIGIN, state })
  if (!('code' in cb)) throw new Error(cb.error)
  return (await (await app.fetch(await agent.exchangeCode(ORIGIN, cb.code, verifier))).json()) as TokenSet
}

let sid = 0
const agentRequest = (path: string, token?: string) =>
  agent.request(`${ORIGIN}${path}`, ORIGIN, { method: 'GET', accessToken: token, sid: `u-${++sid}`, userId: 'user-1' })

describe('API usage counters (FR-OPS-02)', () => {
  it('counts per hour, agent, subject and route pattern, split into ok / 4xx / 5xx', async () => {
    const t = await signIn()
    const me = counted('GET /api/v1/me')
    expect((await me(await agentRequest('/api/v1/me', t.access_token))).status).toBe(200)
    expect((await me(await agentRequest('/api/v1/me', t.access_token))).status).toBe(200)
    // Signed out with a valid Session: 401 from the scope check, the agent is still known.
    expect((await me(await agentRequest('/api/v1/me'))).status).toBe(401)
    // No Poppy headers at all: nobody is known.
    expect((await counted('GET /api/v1/quests')(new Request(`${ORIGIN}/api/v1/quests`))).status).toBe(200)
    expect(tasks).toHaveLength(4)
    await flush()

    const [alice] = await app.deps.db.select().from(accounts)
    const rows = await app.deps.db.select().from(apiUsageHourly)
    const bucket = new Date('2027-02-01T10:00:00Z')
    expect(rows).toEqual(
      expect.arrayContaining([
        { bucket, clientId: agent.clientId, subjectKey: alice.subjectId, route: 'GET /api/v1/me', ok: 2, clientError: 0, serverError: 0 },
        { bucket, clientId: agent.clientId, subjectKey: '-', route: 'GET /api/v1/me', ok: 0, clientError: 1, serverError: 0 },
        { bucket, clientId: '-', subjectKey: '-', route: 'GET /api/v1/quests', ok: 1, clientError: 0, serverError: 0 },
      ]),
    )
    expect(rows).toHaveLength(3)
    // Never the raw account id or wallet: only the pseudonymous subject.
    expect(JSON.stringify(rows)).not.toContain(alice.id)
  })

  it('keys by subject, so counts outlive the account', async () => {
    const t = await signIn()
    const [alice] = await app.deps.db.select().from(accounts)
    await counted('GET /api/v1/me')(await agentRequest('/api/v1/me', t.access_token))
    await app.deps.db.delete(accounts).where(eq(accounts.id, alice.id))
    await flush()
    // The account is gone before the count lands: it is recorded without a subject.
    expect(await app.deps.db.select().from(apiUsageHourly)).toMatchObject([{ subjectKey: '-', ok: 1 }])
  })

  it('counts server errors, and a failing counter never fails the request', async () => {
    const boom = withUsage('GET /x', async () => new Response('x', { status: 503 }), () => app.deps, (t) => tasks.push(t))
    expect((await boom(new Request(`${ORIGIN}/x`))).status).toBe(503)
    await flush()
    expect(await app.deps.db.select().from(apiUsageHourly)).toMatchObject([{ route: 'GET /x', serverError: 1 }])

    const broken = withUsage('GET /y', async () => new Response('ok'), () => { throw new Error('no db') }, (t) => tasks.push(t))
    expect((await broken(new Request(`${ORIGIN}/y`))).status).toBe(200)
    await expect(flush()).resolves.toBeUndefined()
  })

  it('classifies status codes and buckets by the UTC hour', async () => {
    expect([200, 202, 302, 399, 400, 401, 429, 499, 500, 503].map(usageClass)).toEqual([
      'ok', 'ok', 'ok', 'ok', 'client_error', 'client_error', 'client_error', 'client_error', 'server_error', 'server_error',
    ])
    expect(hourBucket(new Date('2027-02-01T10:59:59.999Z'))).toEqual(new Date('2027-02-01T10:00:00Z'))
    const at = new Date('2027-02-01T11:00:00Z')
    await recordUsage(app.deps.db, { at, clientId: null, accountId: null, route: 'GET /z', status: 200 })
    await recordUsage(app.deps.db, { at: new Date('2027-02-01T10:59:00Z'), clientId: null, accountId: null, route: 'GET /z', status: 200 })
    expect((await app.deps.db.select().from(apiUsageHourly)).map((r) => [r.bucket.toISOString(), r.ok]).sort()).toEqual([
      ['2027-02-01T10:00:00.000Z', 1],
      ['2027-02-01T11:00:00.000Z', 1],
    ])
  })
})
