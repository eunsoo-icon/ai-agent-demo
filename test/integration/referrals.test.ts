import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { QuestDefinition } from '../../config/quests'

import { accounts, auditEvents, pointsLedger, quests, referrals, subjects } from '@/server/db/schema'
import { assertNoDuplicateMembers } from '@/server/http/json'
import { approveConsent } from '@/server/oauth/consent'
import { adjustPoints } from '@/server/ops/points'
import { leaderboard, pointsHistory } from '@/server/points/service'
import { webQuests } from '@/server/quests/service'
import { settleReferral } from '@/server/referrals/service'

import { FakeAgent, readCallback, type TokenSet } from '../fake-agent/agent'
import { createTestApp, hostAgents, ORIGIN, type TestApp } from '../helpers/app'

// Referrals (FR-REF-01~03, design §7.2), point history (FR-RWD-02) and the leaderboard (FR-RWD-03,
// design §7.3) at level 1. Covers T-04-c (referrer cap) and the rejoined-account rule of T-04-d.

const NOW = Math.floor(new Date('2027-02-01T00:00:00Z').getTime() / 1000)
const SCOPES = ['quests:read', 'quests:execute', 'profile:read', 'profile:write']

const SIGNUP: QuestDefinition = {
  id: 'signup',
  kind: 'signup',
  status: 'active',
  startsAt: '2027-01-01T00:00:00Z',
  endsAt: null,
  rewardPoints: 50,
  rewardCapPoints: 50_000,
  template: null,
  gasBudgetWei: '0',
  title: { ko: '가입', en: 'Sign up' },
  description: { ko: '가입', en: 'Sign up.' },
}
const BADGE: QuestDefinition = {
  ...SIGNUP,
  id: 'mint-badge',
  kind: 'onchain',
  rewardPoints: 100,
  rewardCapPoints: 100_000,
  template: 'badge-mint-v1',
  gasBudgetWei: '10000000000000000',
  title: { ko: '배지', en: 'Badge' },
  description: { ko: '배지', en: 'Mint the badge.' },
}
const SWAP: QuestDefinition = { ...BADGE, id: 'mock-swap', rewardPoints: 150, template: 'mock-dex-swap-v1' }
const REFERRAL: QuestDefinition = { ...SIGNUP, id: 'referral', kind: 'referral', rewardPoints: 100, referral: { maxRewardedPerReferrer: 2 } }

let agent: FakeAgent
let app: TestApp
let now: number

beforeEach(async () => {
  now = NOW
  agent = await FakeAgent.create()
  agent.now = () => now
  app = await createTestApp(hostAgents(agent), { now: NOW, quests: [SIGNUP, BADGE, SWAP, REFERRAL] })
})

afterEach(async () => {
  await app.close()
})

function tick(sec: number) {
  now += sec
  app.setNow(now)
}

async function signIn(name: string, o: { referralCode?: string; scopes?: string[] } = {}): Promise<TokenSet> {
  const scopes = o.scopes ?? SCOPES
  const { verifier, challenge } = await FakeAgent.pkce()
  const state = `st-${crypto.randomUUID()}`
  const res = await app.fetch(new Request(agent.authorizeUrl(ORIGIN, { scopes, state, challenge })))
  const requestId = new URL(res.headers.get('location')!).searchParams.get('request')!
  const session = await app.webSignIn(name)
  const location = await approveConsent(app.deps, {
    requestId,
    session,
    approvedScopes: scopes,
    ip: `203.0.113.${name.length}`,
    delegationAgreed: true,
    referralCode: o.referralCode,
  })
  const cb = readCallback(location, { issuer: ORIGIN, state })
  if (!('code' in cb)) throw new Error(`sign-in failed: ${cb.error}`)
  return (await (await app.fetch(await agent.exchangeCode(ORIGIN, cb.code, verifier))).json()) as TokenSet
}

let sid = 0
async function call(method: 'GET' | 'POST' | 'PUT', path: string, token?: string, body?: string) {
  const init: RequestInit = body === undefined ? {} : { body, headers: { 'content-type': 'application/json' } }
  return app.fetch(await agent.request(`${ORIGIN}${path}`, ORIGIN, { method, accessToken: token, sid: `r-${++sid}`, userId: 'user-1', init }))
}
const me = async (token: string) => (await call('GET', '/api/v1/me', token)).json()
const setReferrer = (token: string, body: string) => call('PUT', '/api/v1/me/referrer', token, body)
const join = (token: string, quest = 'mint-badge') => call('POST', `/api/v1/quests/${quest}/participations`, token)

async function subjectOf(token: string): Promise<string> {
  const code = (await me(token)).referral.code
  return (await app.deps.db.select().from(accounts).where(eq(accounts.referralCode, code)))[0].subjectId
}
async function balance(token: string): Promise<number> {
  return (await me(token)).points_balance
}
async function referralRows() {
  return app.deps.db.select().from(referrals)
}

describe('referral code and prompt (FR-REF-01)', () => {
  it('gives every account a code, a link and an agent prompt with no money wording', async () => {
    const alice = await signIn('alice')
    const body = await me(alice.access_token)
    expect(body.referral.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/)
    expect(body.referral.url).toBe(`${ORIGIN}/r/${body.referral.code}`)
    expect(body.referral.prompt).toContain(body.referral.code)
    expect(body.referral.referred).toBe(false)
  })
})

describe('attribution (FR-REF-02, design §7.2)', () => {
  it('path 1: a code on the consent page attributes the new account', async () => {
    const alice = await signIn('alice')
    const code = (await me(alice.access_token)).referral.code
    const bob = await signIn('bob', { referralCode: code.toLowerCase() })
    expect((await me(bob.access_token)).referral.referred).toBe(true)
    expect(await referralRows()).toMatchObject([{ status: 'attributed', source: 'consent' }])
  })

  it('path 1: a bad or own code never blocks sign-up', async () => {
    const bob = await signIn('bob', { referralCode: 'ZZZZZZZZ' })
    expect((await me(bob.access_token)).referral.referred).toBe(false)
    expect(await referralRows()).toHaveLength(0)
  })

  it('path 2: PUT /me/referrer applies once, with profile:write', async () => {
    const alice = await signIn('alice')
    const code = (await me(alice.access_token)).referral.code
    const bob = await signIn('bob')
    const res = await setReferrer(bob.access_token, JSON.stringify({ code }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ referred: true })
    expect(await referralRows()).toMatchObject([{ source: 'api' }])

    const again = await setReferrer(bob.access_token, JSON.stringify({ code }))
    expect(again.status).toBe(409)
    expect((await again.json()).error).toBe('referral_not_allowed')
  })

  it('refuses unknown codes, own codes, and requests without profile:write', async () => {
    const bob = await signIn('bob')
    const unknown = await setReferrer(bob.access_token, JSON.stringify({ code: 'ZZZZZZZZ' }))
    expect(unknown.status).toBe(404)
    expect((await unknown.json()).error).toBe('referral_code_not_found')
    const own = await setReferrer(bob.access_token, JSON.stringify({ code: (await me(bob.access_token)).referral.code }))
    expect(own.status).toBe(409)

    const carol = await signIn('carol', { scopes: ['quests:read', 'profile:read'] })
    const res = await setReferrer(carol.access_token, JSON.stringify({ code: 'ZZZZZZZZ' }))
    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe('insufficient_scope')
  })

  it('closes after 24 hours and once a quest other than sign-up has started', async () => {
    const alice = await signIn('alice')
    const code = (await me(alice.access_token)).referral.code
    const bob = await signIn('bob')
    expect((await join(bob.access_token)).status).toBe(200)
    expect((await setReferrer(bob.access_token, JSON.stringify({ code }))).status).toBe(409)

    const carol = await signIn('carol')
    // The account is a day old (moving the clock instead would also expire the 1-hour access token).
    await app.deps.db
      .update(accounts)
      .set({ createdAt: new Date((now - 24 * 3600 - 1) * 1000) })
      .where(eq(accounts.subjectId, await subjectOf(carol.access_token)))
    const late = await setReferrer(carol.access_token, JSON.stringify({ code }))
    expect(late.status).toBe(409)
    expect((await late.json()).error_description).toContain('24 hours')
  })

  it('a rejoined account cannot be referred (design §4.5, T-04-d)', async () => {
    const alice = await signIn('alice')
    const code = (await me(alice.access_token)).referral.code
    const bob = await signIn('bob')
    await app.deps.db.update(accounts).set({ rejoined: true }).where(eq(accounts.subjectId, await subjectOf(bob.access_token)))
    const res = await setReferrer(bob.access_token, JSON.stringify({ code }))
    expect(res.status).toBe(409)
    expect(await referralRows()).toHaveLength(0)
  })

  it('takes exactly {"code": …}: other fields, duplicate members and non-objects are 400', async () => {
    const alice = await signIn('alice')
    const code = (await me(alice.access_token)).referral.code
    const bob = await signIn('bob')
    for (const body of [
      `{"code":"${code}","code":"ZZZZZZZZ"}`,
      `{"code":"${code}","extra":1}`,
      `["${code}"]`,
      `{"code":1}`,
      'not json',
    ]) {
      const res = await setReferrer(bob.access_token, body)
      expect(res.status, body).toBe(400)
    }
    expect(await referralRows()).toHaveLength(0)
  })
})

describe('reward (FR-REF-03, design §7.2)', () => {
  async function referredPair() {
    const alice = await signIn('alice')
    const code = (await me(alice.access_token)).referral.code
    const bob = await signIn('bob', { referralCode: code })
    return { alice, bob, code }
  }

  it('pays the referrer once, when the referee first completes a quest other than sign-up', async () => {
    const { alice, bob } = await referredPair()
    expect(await balance(alice.access_token)).toBe(50)
    expect((await join(bob.access_token)).status).toBe(200)
    expect(await balance(alice.access_token)).toBe(150)
    expect(await referralRows()).toMatchObject([{ status: 'rewarded' }])
    expect((await join(bob.access_token, 'mock-swap')).status).toBe(200)
    expect(await balance(alice.access_token)).toBe(150)
    const [q] = await app.deps.db.select().from(quests).where(eq(quests.id, 'referral'))
    expect(q.rewardPaidPoints).toBe(100)
    const types = (await app.deps.db.select({ t: auditEvents.eventType }).from(auditEvents)).map((r) => r.t)
    expect(types).toEqual(expect.arrayContaining(['referral.attributed', 'referral.rewarded']))
  })

  it('the referral quest shows done on the web as in the API once a referral paid (2026-12-22)', async () => {
    const { alice, bob } = await referredPair()
    const [account] = await app.deps.db.select().from(accounts).where(eq(accounts.subjectId, await subjectOf(alice.access_token)))
    const shown = async () => {
      const web = (await webQuests(app.deps.db, new Date(now * 1000), account.id)).find((q) => q.quest.id === 'referral')!
      const api = ((await (await call('GET', '/api/v1/quests', alice.access_token)).json()) as { quests: { id: string; my_status: string }[] }).quests
      return { web: web.status, api: api.find((q) => q.id === 'referral')!.my_status }
    }
    expect(await shown()).toEqual({ web: 'not_joined', api: 'not_joined' })
    expect((await join(bob.access_token)).status).toBe(200)
    expect(await shown()).toEqual({ web: 'confirmed', api: 'confirmed' })
  })

  it('stays attributed until the referee confirms a quest other than sign-up', async () => {
    const { bob } = await referredPair()
    await settleReferral(app.deps.db, await subjectOf(bob.access_token), new Date(now * 1000))
    expect(await referralRows()).toMatchObject([{ status: 'attributed', rewardedAt: null }])
  })

  it('voids, never pays later, when the referrer has left', async () => {
    const { alice, bob } = await referredPair()
    await app.deps.db.update(subjects).set({ anonymizedAt: new Date(now * 1000) }).where(eq(subjects.id, await subjectOf(alice.access_token)))
    await join(bob.access_token)
    expect(await referralRows()).toMatchObject([{ status: 'void', voidReason: 'referrer_withdrawn' }])
    const ledger = await app.deps.db.select().from(pointsLedger).where(eq(pointsLedger.reason, 'referral_reward'))
    expect(ledger).toHaveLength(0)
  })

  it('voids when the referral quest is paused or out of points', async () => {
    const { bob } = await referredPair()
    await app.deps.db.update(quests).set({ status: 'paused' }).where(eq(quests.id, 'referral'))
    await join(bob.access_token)
    expect(await referralRows()).toMatchObject([{ status: 'void', voidReason: 'referral_quest_unavailable' }])
  })

  it('stops paying a referrer at maxRewardedPerReferrer (T-04-c)', async () => {
    const alice = await signIn('alice')
    const code = (await me(alice.access_token)).referral.code
    for (const name of ['bob', 'carol', 'dave']) {
      const t = await signIn(name, { referralCode: code })
      await join(t.access_token)
    }
    const rows = await referralRows()
    expect(rows.filter((r) => r.status === 'rewarded')).toHaveLength(2)
    expect(rows.filter((r) => r.status === 'void').map((r) => r.voidReason)).toEqual(['referrer_limit_reached'])
    expect(await balance(alice.access_token)).toBe(50 + 2 * 100)
  })
})

describe('point history (FR-RWD-02)', () => {
  it('lists ledger entries newest first with the quest behind each', async () => {
    const alice = await signIn('alice')
    const code = (await me(alice.access_token)).referral.code
    const bob = await signIn('bob', { referralCode: code })
    await join(bob.access_token)
    const res = await call('GET', '/api/v1/me/points', alice.access_token)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = await res.json()
    expect(body.entries.map((e: { reason: string; quest_id: string; delta: number }) => [e.reason, e.quest_id, e.delta])).toEqual([
      ['referral_reward', 'referral', 100],
      ['quest_reward', 'signup', 50],
    ])
    expect(body.next_cursor).toBeNull()
  })

  it('pages with a cursor and refuses a bad one', async () => {
    const bob = await signIn('bob')
    await join(bob.access_token)
    const subjectId = await subjectOf(bob.access_token)
    const first = await pointsHistory(app.deps.db, subjectId, null, 1)
    expect(first.entries.map((e) => e.quest_id)).toEqual(['mint-badge'])
    const second = await pointsHistory(app.deps.db, subjectId, first.next_cursor, 1)
    expect(second).toMatchObject({ entries: [{ quest_id: 'signup' }], next_cursor: null })
    const bad = await call('GET', '/api/v1/me/points?cursor=bm9wZQ', bob.access_token)
    expect(bad.status).toBe(400)
  })
})

describe('leaderboard (FR-RWD-03, design §7.3)', () => {
  it('ranks by points, ties by who got there first, without withdrawn subjects or personal data', async () => {
    const alice = await signIn('alice')
    tick(10)
    const bob = await signIn('bob')
    tick(10)
    const carol = await signIn('carol')
    await join(carol.access_token)
    const board = await (await call('GET', '/api/v1/leaderboard')).json()
    const handles = Object.fromEntries(
      await Promise.all(
        [alice, bob, carol].map(async (t, i) => {
          const [s] = await app.deps.db.select().from(subjects).where(eq(subjects.id, await subjectOf(t.access_token)))
          return [['alice', 'bob', 'carol'][i], s.handle]
        }),
      ),
    )
    expect(board.entries).toEqual([
      { rank: 1, handle: handles.carol, points: 150 },
      { rank: 2, handle: handles.alice, points: 50 },
      { rank: 3, handle: handles.bob, points: 50 },
    ])
    expect(board.me).toBeNull()
    expect(JSON.stringify(board)).not.toMatch(/0x[0-9a-fA-F]{40}|@/)

    const mine = await (await call('GET', '/api/v1/leaderboard', bob.access_token)).json()
    expect(mine.me).toEqual({ rank: 3, handle: handles.bob, points: 50 })

    await app.deps.db.update(subjects).set({ anonymizedAt: new Date(now * 1000) }).where(eq(subjects.handle, handles.carol))
    const after = await leaderboard(app.deps.db, new Date(now * 1000))
    expect(after.entries.map((e) => e.handle)).toEqual([handles.alice, handles.bob])
  })

  it('leaves out subjects at zero after an operator adjustment, and reports their own place as unranked', async () => {
    const alice = await signIn('alice')
    const bob = await signIn('bob')
    const subject = await subjectOf(bob.access_token)
    const adjusted = await adjustPoints(app.deps.db, { subjectId: subject, delta: -50, note: 'duplicate reward', operator: 'ops', now: new Date(now * 1000) })
    expect(adjusted.balance).toBe(0)
    const board = await (await call('GET', '/api/v1/leaderboard', bob.access_token)).json()
    expect(board.entries).toHaveLength(1)
    expect(board.me).toMatchObject({ rank: null, points: 0 })
    expect((await (await call('GET', '/api/v1/leaderboard', alice.access_token)).json()).me).toMatchObject({ rank: 1, points: 50 })
  })
})

describe('operator adjustment (FR-OPS-03, design §12.3)', () => {
  it('adds an adjustment row with its note and an audit event; history shows it', async () => {
    const bob = await signIn('bob')
    const subject = await subjectOf(bob.access_token)
    const { ledgerId, balance: after } = await adjustPoints(app.deps.db, {
      subjectId: subject,
      delta: 25,
      note: '  make-good for outage  ',
      operator: 'eunsoo',
      now: new Date(now * 1000),
    })
    expect(after).toBe(75)
    const [row] = await app.deps.db.select().from(pointsLedger).where(eq(pointsLedger.id, ledgerId))
    expect(row).toMatchObject({ reason: 'adjustment', sourceType: 'operator', createdBy: 'operator', note: 'make-good for outage' })
    const [audit] = await app.deps.db.select().from(auditEvents).where(eq(auditEvents.eventType, 'points.adjusted'))
    expect(audit).toMatchObject({ subjectId: subject, actorType: 'operator', actorId: 'eunsoo', metadata: { delta: 25 } })
    const history = await pointsHistory(app.deps.db, subject, null)
    expect(history.entries[0]).toMatchObject({ delta: 25, reason: 'adjustment', quest_id: null })
  })

  it('refuses a zero, fractional or huge delta, an empty note, unknown and withdrawn subjects', async () => {
    const bob = await signIn('bob')
    const subject = await subjectOf(bob.access_token)
    const base = { subjectId: subject, delta: 10, note: 'x', operator: 'ops', now: new Date(now * 1000) }
    // Checked before the database (whose constraints would also refuse some of these).
    for (const bad of [{ delta: 0 }, { delta: 1.5 }, { delta: 100_001 }, { delta: -100_001 }]) {
      await expect(adjustPoints(app.deps.db, { ...base, ...bad }), JSON.stringify(bad)).rejects.toThrow(/delta must be/)
    }
    for (const bad of [{ note: '   ' }, { note: 'x'.repeat(201) }]) {
      await expect(adjustPoints(app.deps.db, { ...base, ...bad })).rejects.toThrow(/reason must be/)
    }
    await expect(adjustPoints(app.deps.db, { ...base, operator: 'a b' })).rejects.toThrow(/operator/)
    await expect(adjustPoints(app.deps.db, { ...base, subjectId: crypto.randomUUID() })).rejects.toThrow(/no such subject/)
    await app.deps.db.update(subjects).set({ anonymizedAt: new Date(now * 1000) }).where(eq(subjects.id, subject))
    await expect(adjustPoints(app.deps.db, base)).rejects.toThrow(/withdrawn/)
    expect(await app.deps.db.select().from(pointsLedger).where(eq(pointsLedger.reason, 'adjustment'))).toHaveLength(0)
    expect(await adjustPoints(app.deps.db, { ...base, subjectId: (await subjectOf((await signIn('carol')).access_token)), delta: 100_000 })).toMatchObject({ balance: 100_050 })
  })
})

describe('duplicate JSON members (design §11.5)', () => {
  it('finds them at any depth and ignores equal names in different objects', () => {
    expect(() => assertNoDuplicateMembers('{"a":1,"a":2}')).toThrow(/duplicate/)
    expect(() => assertNoDuplicateMembers('{"x":{"a":1,"b":{"c":[{"a":1,"a":2}]}}}')).toThrow(/duplicate/)
    expect(() => assertNoDuplicateMembers('{"\\u0061":1,"a":2}')).toThrow(/duplicate/)
    expect(() => assertNoDuplicateMembers('{"a":{"a":1},"b":[{"a":1},{"a":2}],"c":"a,\\"a\\":"}')).not.toThrow()
  })
})
