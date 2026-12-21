import { createHmac, generateKeyPairSync } from 'node:crypto'

import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { QuestDefinition } from '../../config/quests'

import { auditEvents, participations, rateLimitCounters, settings, webhookEvents, webSessions } from '@/server/db/schema'
import { approveConsent } from '@/server/oauth/consent'
import { submitAttempt } from '@/server/quests/reconcile'
import { isKillSwitchOn } from '@/server/settings/settings'
import { normalizeKey, quorumProblems, watchSignerQuorum, type QuorumSnapshot } from '@/server/wallet/quorum-watch'

import { FakeAgent, readCallback, type TokenSet } from '../fake-agent/agent'
import { createTestApp, hostAgents, ORIGIN, TEST_CRON_SECRET, TEST_WEBHOOK_SECRET, type TestApp } from '../helpers/app'

// The four confirmation paths (design §6.5): the wait inside POST, lazy re-check on read, the Privy
// webhook (T-05-e) and the daily cron, plus lost-response recovery (§6.3, §6.4) and the signer
// quorum watch (§12.5).

const NOW = Math.floor(new Date('2027-02-01T00:00:00Z').getTime() / 1000)

const BADGE: QuestDefinition = {
  id: 'mint-badge',
  kind: 'onchain',
  status: 'active',
  startsAt: '2027-01-01T00:00:00Z',
  endsAt: null,
  rewardPoints: 100,
  rewardCapPoints: 100_000,
  template: 'badge-mint-v1',
  gasBudgetWei: '10000000000000000',
  title: { ko: '배지', en: 'Badge' },
  description: { ko: '배지', en: 'Mint the badge.' },
}

let agent: FakeAgent
let app: TestApp
let now: number
let tokens: TokenSet

beforeEach(async () => {
  now = NOW
  agent = await FakeAgent.create()
  agent.now = () => now
  app = await createTestApp(hostAgents(agent), { now: NOW, quests: [BADGE] })
  tokens = await signIn('alice')
})

afterEach(async () => {
  await app.close()
})

function tick(sec: number) {
  now += sec
  app.setNow(now)
}

async function signIn(name: string): Promise<TokenSet> {
  const scopes = ['quests:read', 'quests:execute']
  const { verifier, challenge } = await FakeAgent.pkce()
  const state = `st-${crypto.randomUUID()}`
  const res = await app.fetch(new Request(agent.authorizeUrl(ORIGIN, { scopes, state, challenge })))
  const requestId = new URL(res.headers.get('location')!).searchParams.get('request')!
  const session = await app.webSignIn(name)
  const location = await approveConsent(app.deps, { requestId, session, approvedScopes: scopes, ip: '203.0.113.9', delegationAgreed: true })
  const cb = readCallback(location, { issuer: ORIGIN, state })
  if (!('code' in cb)) throw new Error(cb.error)
  return (await (await app.fetch(await agent.exchangeCode(ORIGIN, cb.code, verifier))).json()) as TokenSet
}

let sid = 0
async function call(method: 'GET' | 'POST', path: string) {
  return app.fetch(await agent.request(`${ORIGIN}${path}`, ORIGIN, { method, accessToken: tokens.access_token, sid: `s-${++sid}`, userId: 'user-1' }))
}
const join = () => call('POST', '/api/v1/quests/mint-badge/participations')
const get = (id: string) => call('GET', `/api/v1/participations/${id}`)

async function row(id: string) {
  return (await app.deps.db.select().from(participations).where(eq(participations.id, id)))[0]
}

describe('202 and the lazy re-check on read (design §6.5 paths 1 and 3)', () => {
  it('answers 202 with Location while unconfirmed, and a later read confirms from the chain', async () => {
    app.executor.autoMine = false
    app.deps.confirmWait.totalMs = 0
    const res = await join()
    expect(res.status).toBe(202)
    const body = await res.json()
    expect(body).toMatchObject({ status: 'submitted', poll_after_seconds: 5, tx_hash: null })
    expect(res.headers.get('location')).toBe(`${ORIGIN}/api/v1/participations/${body.id}`)

    // Not mined yet: the read checks, records the check, and stays submitted.
    expect((await (await get(body.id)).json()).status).toBe('submitted')
    const checked = (await row(body.id)).lastCheckedAt
    expect(checked).not.toBeNull()

    app.executor.mine(app.executor.txs[0].id)
    // Checked less than 5 s ago: the read does not go to the provider again.
    expect((await (await get(body.id)).json()).status).toBe('submitted')
    tick(5)
    const done = await (await get(body.id)).json()
    expect(done).toMatchObject({ status: 'confirmed', points_awarded: 100 })
    expect(done).not.toHaveProperty('poll_after_seconds')
  })

  it('waits inside POST and returns 200 when the chain confirms during the wait', async () => {
    app.executor.autoMine = false
    let polls = 0
    app.deps.sleep = async () => {
      if (++polls === 2) app.executor.mine(app.executor.txs[0].id)
    }
    const res = await join()
    expect(res.status).toBe(200)
    expect((await res.json()).status).toBe('confirmed')
  })

  it('keeps a submitted participation as it is while Privy or the RPC is down', async () => {
    app.executor.autoMine = false
    app.deps.confirmWait.totalMs = 0
    const { id } = await (await join()).json()
    app.executor.mine(app.executor.txs[0].id)
    app.chain.unavailable = true
    expect((await (await get(id)).json()).status).toBe('submitted')
    app.chain.unavailable = false
    tick(5)
    expect((await (await get(id)).json()).status).toBe('confirmed')
  })
})

describe('lost responses and resubmission (design §6.3, §6.4)', () => {
  it('a response lost after Privy accepted: 503, then the reference lookup finds it and nothing is sent twice', async () => {
    app.executor.script = ['lost']
    const res = await join()
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('120')
    const [p] = await app.deps.db.select().from(participations)
    expect(p).toMatchObject({ status: 'requested', attempt: 1 })
    expect(p.submitStartedAt).not.toBeNull()

    // Within the lease nobody resubmits, not even a retried POST.
    const early = await join()
    expect(early.status).toBe(202)
    expect((await early.json()).status).toBe('requested')
    expect(app.executor.submissions).toHaveLength(1)

    // A caller holding a stale copy (no lease seen) still cannot take the lease (the claim UPDATE).
    await submitAttempt(app.deps, { ...p, submitStartedAt: null })
    expect(app.executor.submissions).toHaveLength(1)

    tick(121)
    const done = await (await get(p.id)).json()
    expect(done).toMatchObject({ status: 'confirmed', attempt: 1 })
    expect(app.executor.txs).toHaveLength(1)
    expect(app.executor.submissions).toHaveLength(1)
  })

  it('no transaction under the reference: resend with the same key; a second 5xx moves to a new key', async () => {
    app.executor.script = ['unavailable', 'unavailable']
    const first = await join()
    expect(first.status).toBe(503)
    const [p] = await app.deps.db.select().from(participations)

    tick(121)
    // Resent with the same key, 5xx again: Privy replays a 5xx for that key, so attempt 2 follows.
    expect((await (await get(p.id)).json()).status).toBe('requested')
    expect(await row(p.id)).toMatchObject({ status: 'requested', attempt: 2, submitStartedAt: null })

    const done = await (await get(p.id)).json()
    expect(done).toMatchObject({ status: 'confirmed', attempt: 2 })
    expect(app.executor.submissions.map((s) => s.key)).toEqual([`${p.id}:1`, `${p.id}:1`, `${p.id}:2`])
    expect(app.executor.txs).toHaveLength(1)
  })

  it('a request that never reaches Privy fails as expired after 24 hours and releases the reservation', async () => {
    app.executor.script = ['unavailable']
    await join()
    const [p] = await app.deps.db.select().from(participations)
    app.executor.lookupsUnavailable = true
    tick(24 * 3600 + 1)
    const res = await app.fetch(new Request(`${ORIGIN}/api/cron/reconcile`, { headers: { authorization: `Bearer ${TEST_CRON_SECRET}` } }))
    expect(res.status).toBe(200)
    expect(await row(p.id)).toMatchObject({ status: 'failed', failureCode: 'expired' })
  })
})

function signed(body: string, o: { id?: string; ts?: number; secret?: string } = {}): Request {
  const id = o.id ?? `msg_${crypto.randomUUID()}`
  const ts = String(o.ts ?? now)
  const key = Buffer.from((o.secret ?? TEST_WEBHOOK_SECRET).replace(/^whsec_/, ''), 'base64')
  const sig = createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64')
  return new Request(`${ORIGIN}/api/webhooks/privy`, {
    method: 'POST',
    headers: { 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': `v1,${sig}`, 'content-type': 'application/json' },
    body,
  })
}

describe('Privy webhook (design §6.5 path 2, T-05-e)', () => {
  async function pending() {
    app.executor.autoMine = false
    app.deps.confirmWait.totalMs = 0
    const { id } = await (await join()).json()
    app.executor.mine(app.executor.txs[0].id)
    return id as string
  }

  it('a signed event for the current attempt reconciles from fresh reads', async () => {
    const id = await pending()
    const body = JSON.stringify({ type: 'transaction.confirmed', data: { reference_id: `${id}:1`, status: 'confirmed' } })
    const res = await app.fetch(signed(body))
    expect(res.status).toBe(200)
    expect((await row(id)).status).toBe('confirmed')
  })

  it('refuses a bad signature, another secret, or a timestamp more than 5 minutes off', async () => {
    const id = await pending()
    const body = JSON.stringify({ type: 'transaction.confirmed', reference_id: `${id}:1` })
    const tampered = signed(body)
    const forged = new Request(tampered.url, { method: 'POST', headers: tampered.headers, body: body.replace('confirmed', 'failed') })
    expect((await app.fetch(forged)).status).toBe(401)
    expect((await app.fetch(signed(body, { secret: `whsec_${Buffer.alloc(24, 1).toString('base64')}` }))).status).toBe(401)
    expect((await app.fetch(signed(body, { ts: now - 301 }))).status).toBe(401)
    expect((await app.fetch(signed(body, { ts: now + 301 }))).status).toBe(401)
    expect((await app.fetch(new Request(`${ORIGIN}/api/webhooks/privy`, { method: 'POST', body }))).status).toBe(401)
    expect((await row(id)).status).toBe('submitted')
    expect(await app.deps.db.select().from(webhookEvents)).toHaveLength(0)
  })

  it('handles an event id once', async () => {
    const id = await pending()
    const body = JSON.stringify({ type: 'transaction.confirmed', reference_id: `${id}:1` })
    expect(await (await app.fetch(signed(body, { id: 'msg_same' }))).json()).toEqual({ ok: true })
    expect(await (await app.fetch(signed(body, { id: 'msg_same' }))).json()).toEqual({ ok: true, duplicate: true })
  })

  it('ignores events for an earlier attempt or without our reference', async () => {
    const id = await pending()
    const old = JSON.stringify({ type: 'transaction.failed', reference_id: `${id}:2` })
    expect((await (await app.fetch(signed(old))).json()).ignored).toBe('unknown or old attempt')
    const none = JSON.stringify({ type: 'transaction.confirmed', reference_id: 'spike-x' })
    expect((await (await app.fetch(signed(none))).json()).ignored).toBe('no participation reference')
    expect((await row(id)).status).toBe('submitted')
  })
})

describe('daily cron (design §6.5 path 4)', () => {
  const cron = (auth?: string) =>
    app.fetch(new Request(`${ORIGIN}/api/cron/reconcile`, { headers: auth ? { authorization: auth } : {} }))

  it('needs the cron secret', async () => {
    expect((await cron()).status).toBe(401)
    expect((await cron('Bearer wrong')).status).toBe(401)
    expect((await cron(`Basic ${TEST_CRON_SECRET}`)).status).toBe(401)
  })

  it('confirms open participations and deletes expired rows', async () => {
    app.executor.autoMine = false
    app.deps.confirmWait.totalMs = 0
    const { id } = await (await join()).json()
    app.executor.mine(app.executor.txs[0].id)
    const old = new Date((now - 3 * 86_400) * 1000)
    await app.deps.db.insert(webSessions).values({ idHash: 'expired-session', privyUserId: 'did:privy:x', expiresAt: old })
    await app.deps.db.insert(rateLimitCounters).values({ key: 'ip:old', windowStart: old, count: 1 })
    await app.deps.db.insert(webhookEvents).values({ eventId: 'msg_old', receivedAt: new Date((now - 8 * 86_400) * 1000) })

    const res = await cron(`Bearer ${TEST_CRON_SECRET}`)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({ quorum: 'not_configured', reconciled: 1, outcomes: { confirmed: 1 } })
    expect(body.cleaned).toMatchObject({ web_sessions: 1, webhook_events: 1 })
    expect(body.cleaned.rate_limit_counters).toBeGreaterThanOrEqual(1)
    expect((await row(id)).status).toBe('confirmed')
    expect(await app.deps.db.select().from(webSessions).where(eq(webSessions.idHash, 'expired-session'))).toHaveLength(0)
  })
})

describe('signer quorum watch (design §12.5)', () => {
  const pub = () => generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  const ours = pub()
  const next = pub()
  const quorum = (keys: string[], o: Partial<QuorumSnapshot> = {}): QuorumSnapshot => ({
    authorization_keys: keys.map((k) => ({ public_key: k })),
    authorization_threshold: 1,
    user_ids: null,
    ...o,
  })

  it('accepts our key alone, or with the announced rotation key, in PEM or bare form', () => {
    expect(quorumProblems(quorum([ours]), { current: ours })).toEqual([])
    expect(quorumProblems(quorum([ours, next]), { current: ours, rotation: next })).toEqual([])
    const pem = `-----BEGIN PUBLIC KEY-----\n${ours.match(/.{1,64}/g)!.join('\n')}\n-----END PUBLIC KEY-----`
    expect(quorumProblems(quorum([pem]), { current: ours })).toEqual([])
    expect(normalizeKey(pem)).toBe(ours)
  })

  it('flags a missing current key, an unknown key, members, nesting and threshold', () => {
    const stranger = pub()
    expect(quorumProblems(quorum([stranger]), { current: ours })).toEqual([
      'our current key is not in the quorum',
      'the quorum has a key we did not expect',
    ])
    expect(quorumProblems(quorum([ours, next]), { current: ours })).toEqual(['the quorum has a key we did not expect'])
    expect(quorumProblems(quorum([ours], { user_ids: ['did:privy:x'] }), { current: ours })).toEqual(['the quorum has user members'])
    expect(quorumProblems(quorum([ours], { key_quorum_ids: ['kq'] }), { current: ours })).toEqual(['the quorum has nested quorums'])
    expect(quorumProblems(quorum([ours], { authorization_threshold: 2 }), { current: ours })).toEqual(['the quorum threshold is not 1'])
  })

  it('turns the kill switch on and audits a mismatch; an unreachable Privy changes nothing', async () => {
    const at = new Date(now * 1000)
    const down = await watchSignerQuorum(app.deps.db, { getSignerQuorum: async () => Promise.reject(new Error('down')) }, { current: ours }, at)
    expect(down).toBe('unreachable')
    expect(await isKillSwitchOn(app.deps.db)).toBe(false)
    expect(await watchSignerQuorum(app.deps.db, { getSignerQuorum: async () => quorum([ours]) }, { current: ours }, at)).toBe('ok')
    expect(await isKillSwitchOn(app.deps.db)).toBe(false)

    const taken = await watchSignerQuorum(app.deps.db, { getSignerQuorum: async () => quorum([pub()]) }, { current: ours }, at)
    expect(taken).toBe('mismatch')
    expect(await isKillSwitchOn(app.deps.db)).toBe(true)
    const audits = await app.deps.db.select().from(auditEvents).where(eq(auditEvents.eventType, 'security.kill_switch_on'))
    expect(audits).toMatchObject([{ metadata: { reason: 'signer_quorum_mismatch' } }])
    // Execution stops until the operator turns it off.
    const res = await join()
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('quest_not_active')
    // It never turns itself off, even when the quorum looks right again.
    await watchSignerQuorum(app.deps.db, { getSignerQuorum: async () => quorum([ours]) }, { current: ours }, at)
    expect(await app.deps.db.select().from(settings)).toMatchObject([{ key: 'execution_kill_switch', value: true }])
  })

  it('the cron runs the watch first', async () => {
    app.deps.quorum = { source: { getSignerQuorum: async () => quorum([pub()]) }, expect: { current: ours } }
    const res = await app.fetch(new Request(`${ORIGIN}/api/cron/reconcile`, { headers: { authorization: `Bearer ${TEST_CRON_SECRET}` } }))
    expect((await res.json()).quorum).toBe('mismatch')
    expect(await isKillSwitchOn(app.deps.db)).toBe(true)
  })
})
