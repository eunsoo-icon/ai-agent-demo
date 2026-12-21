import { eq, sql } from 'drizzle-orm'
import { getTableConfig } from 'drizzle-orm/pg-core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { QuestDefinition } from '../../config/quests'

import { confirmsWithdrawal, drainPrivyCleanup, SignerStillAttached, withdrawAccount } from '@/server/accounts/withdraw'
import { FakeIdentityProvider } from '@/server/auth/identity'
import {
  accounts,
  auditEvents,
  oauthGrants,
  participations,
  pointsLedger,
  poppySessions,
  privyCleanupQueue,
  referrals,
  subjects,
  withdrawnIdentities,
} from '@/server/db/schema'
import { approveConsent } from '@/server/oauth/consent'
import { leaderboard } from '@/server/points/service'
import type { FakeWalletService } from '@/server/wallet/service'

import { FakeAgent, readCallback, type TokenSet } from '../fake-agent/agent'
import { createTestApp, hostAgents, ORIGIN, TEST_CRON_SECRET, type TestApp } from '../helpers/app'

// Withdrawal (FR-ACC-05, UC-07, design §4.4, §4.5) at level 1, with the rejoin rule of T-04-d.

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

let agent: FakeAgent
let app: TestApp
let now: number

beforeEach(async () => {
  now = NOW
  agent = await FakeAgent.create()
  agent.now = () => now
  app = await createTestApp(hostAgents(agent), { now: NOW, quests: [SIGNUP, BADGE] })
})

afterEach(async () => {
  await app.close()
})

function tick(sec: number) {
  now += sec
  app.setNow(now)
}

const identity = () => app.deps.identity as FakeIdentityProvider
const wallets = () => app.deps.wallets as FakeWalletService

async function signIn(name: string, referralCode?: string): Promise<TokenSet> {
  const { verifier, challenge } = await FakeAgent.pkce()
  const state = `st-${crypto.randomUUID()}`
  const res = await app.fetch(new Request(agent.authorizeUrl(ORIGIN, { scopes: SCOPES, state, challenge })))
  const requestId = new URL(res.headers.get('location')!).searchParams.get('request')!
  const session = await app.webSignIn(name)
  const location = await approveConsent(app.deps, {
    requestId,
    session,
    approvedScopes: SCOPES,
    ip: '203.0.113.7',
    delegationAgreed: true,
    referralCode,
  })
  const cb = readCallback(location, { issuer: ORIGIN, state })
  if (!('code' in cb)) throw new Error(`sign-in failed: ${cb.error}`)
  return (await (await app.fetch(await agent.exchangeCode(ORIGIN, cb.code, verifier))).json()) as TokenSet
}

let sid = 0
async function call(method: 'GET' | 'POST', path: string, token: string) {
  return app.fetch(await agent.request(`${ORIGIN}${path}`, ORIGIN, { method, accessToken: token, sid: `w-${++sid}`, userId: 'user-1' }))
}
const me = async (token: string) => (await call('GET', '/api/v1/me', token)).json()

async function accountOf(name: string) {
  const { privyUserId } = FakeIdentityProvider.identityFor(name)
  const [a] = await app.deps.db.select().from(accounts).where(eq(accounts.privyUserId, privyUserId))
  return a
}

/** The browser step (removeSigners) and then the server step, as the settings page does. */
async function withdraw(name: string) {
  const a = await accountOf(name)
  wallets().removeSigner(a.privyUserId)
  return withdrawAccount(app.deps, a.id)
}

describe('withdrawal (FR-ACC-05, design §4.4, T-06-a)', () => {
  it('refuses while the agent-quest signer is still on the wallet, and changes nothing', async () => {
    const alice = await signIn('alice')
    const a = await accountOf('alice')
    await expect(withdrawAccount(app.deps, a.id)).rejects.toBeInstanceOf(SignerStillAttached)
    expect(await accountOf('alice')).toBeDefined()
    expect(await app.deps.db.select().from(withdrawnIdentities)).toHaveLength(0)
    expect(await app.deps.db.select().from(privyCleanupQueue)).toHaveLength(0)
    expect((await call('GET', '/api/v1/me', alice.access_token)).status).toBe(200)
  })

  it('deletes the account, keeps the ledger, anonymizes the subject and cuts every agent off', async () => {
    const alice = await signIn('alice')
    expect((await call('POST', '/api/v1/quests/mint-badge/participations', alice.access_token)).status).toBe(200)
    const a = await accountOf('alice')
    const ledgerBefore = await app.deps.db.select().from(pointsLedger).where(eq(pointsLedger.subjectId, a.subjectId))
    expect(ledgerBefore.map((r) => r.delta).sort()).toEqual([100, 50])

    tick(60)
    const { privyUserId } = await withdraw('alice')
    expect(privyUserId).toBe(a.privyUserId)

    expect(await accountOf('alice')).toBeUndefined()
    // Grants and tokens went with the account; the sessions are ended, not deleted.
    expect(await app.deps.db.select().from(oauthGrants)).toHaveLength(0)
    const sessions = await app.deps.db.select().from(poppySessions).where(eq(poppySessions.accountId, a.id))
    for (const s of sessions) expect(s.endedAt).not.toBeNull()

    // The ledger is untouched; the subject stays without personal data.
    expect(await app.deps.db.select().from(pointsLedger).where(eq(pointsLedger.subjectId, a.subjectId))).toEqual(ledgerBefore)
    const [subject] = await app.deps.db.select().from(subjects).where(eq(subjects.id, a.subjectId))
    expect(subject.anonymizedAt).toEqual(new Date(now * 1000))
    const parts = await app.deps.db.select().from(participations).where(eq(participations.subjectId, a.subjectId))
    expect(parts.length).toBeGreaterThan(0)
    for (const p of parts) expect({ wallet: p.walletAddress, tx: p.txHash }).toEqual({ wallet: null, tx: null })

    // Only a keyed hash and a date are kept to spot a rejoin.
    const [w] = await app.deps.db.select().from(withdrawnIdentities)
    expect(w.keyVersion).toBe(Math.max(...app.deps.hmacKeys!.keys()))
    expect(w.withdrawnOn).toBe('2027-02-01')
    expect(Object.keys(w).sort()).toEqual(['identityHmac', 'keyVersion', 'withdrawnOn'])

    const audit = (await app.deps.db.select().from(auditEvents).where(eq(auditEvents.subjectId, a.subjectId))).map((e) => e.eventType)
    expect(audit).toEqual(expect.arrayContaining(['wallet.signer_removed', 'account.withdrawn']))

    // Agents are cut off: the access token and the refresh token stop working.
    expect((await call('GET', '/api/v1/me', alice.access_token)).status).toBe(401)
    const refreshed = await app.fetch(await agent.refresh(ORIGIN, alice.refresh_token))
    expect(refreshed.status).toBe(400)
    expect((await refreshed.json()).error).toBe('invalid_grant')

    // The leaderboard leaves the subject out.
    const board = await leaderboard(app.deps.db, new Date(now * 1000))
    expect(board.entries.map((e) => e.handle)).not.toContain(subject.handle)
  })

  it('deletes the Privy user after the response, retrying with backoff until it succeeds', async () => {
    await signIn('alice')
    identity().failDeletes = true
    const { privyUserId } = await withdraw('alice')

    expect(await drainPrivyCleanup(app.deps, 1, privyUserId)).toEqual({ deleted: 0, failed: 1 })
    let [row] = await app.deps.db.select().from(privyCleanupQueue)
    expect(row).toMatchObject({ privyUserId, attempts: 1, lastError: 'fake provider unavailable' })
    expect(row.nextAttemptAt).toEqual(new Date((now + 60) * 1000))

    // Not due yet: nothing is tried.
    expect(await drainPrivyCleanup(app.deps)).toEqual({ deleted: 0, failed: 0 })
    tick(60)
    expect(await drainPrivyCleanup(app.deps)).toEqual({ deleted: 0, failed: 1 })
    ;[row] = await app.deps.db.select().from(privyCleanupQueue)
    expect(row.attempts).toBe(2)
    expect(row.nextAttemptAt).toEqual(new Date((now + 120) * 1000))

    // The daily cron picks it up once the provider answers again.
    identity().failDeletes = false
    tick(120)
    const res = await app.fetch(new Request(`${ORIGIN}/api/cron/reconcile`, { headers: { authorization: `Bearer ${TEST_CRON_SECRET}` } }))
    expect(res.status).toBe(200)
    expect((await res.json()).privy_users).toEqual({ deleted: 1, failed: 0 })
    expect(identity().deleted).toEqual([privyUserId])
    expect(await app.deps.db.select().from(privyCleanupQueue)).toHaveLength(0)
  })

  it('caps the backoff at one day', async () => {
    await signIn('alice')
    identity().failDeletes = true
    const { privyUserId } = await withdraw('alice')
    await app.deps.db.update(privyCleanupQueue).set({ attempts: 20 }).where(eq(privyCleanupQueue.privyUserId, privyUserId))
    await drainPrivyCleanup(app.deps)
    const [row] = await app.deps.db.select().from(privyCleanupQueue)
    expect(row.nextAttemptAt).toEqual(new Date((now + 24 * 3600) * 1000))
  })
})

describe('confirmation word (design §8.5 rule 5)', () => {
  it('takes only the word of the page language', () => {
    expect(confirmsWithdrawal('ko', '탈퇴')).toBe(true)
    expect(confirmsWithdrawal('ko', '  탈퇴 ')).toBe(true)
    expect(confirmsWithdrawal('en', 'withdraw')).toBe(true)
    for (const [lang, typed] of [['ko', 'withdraw'], ['en', '탈퇴'], ['en', 'Withdraw'], ['ko', '탈퇴할래'], ['ko', ''], ['ko', null], ['ko', ['탈퇴']]] as const) {
      expect(confirmsWithdrawal(lang, typed), JSON.stringify([lang, typed])).toBe(false)
    }
  })
})

describe('rejoining with the same Google account (T-04-d, design §4.5)', () => {
  it('withdrawn_identities points at no other table and holds no account data', async () => {
    const config = getTableConfig(withdrawnIdentities)
    expect(config.foreignKeys).toEqual([])
    expect(config.columns.map((c) => c.name).sort()).toEqual(['identity_hmac', 'key_version', 'withdrawn_on'])
    const { rows } = (await app.deps.db.execute(
      sql`SELECT count(*)::int AS n FROM information_schema.table_constraints WHERE table_name = 'withdrawn_identities' AND constraint_type = 'FOREIGN KEY'`,
    )) as unknown as { rows: { n: number }[] }
    expect(rows[0].n).toBe(0)
  })

  it('makes a new account without the sign-up reward, which cannot be referred', async () => {
    const carol = await signIn('carol')
    const code = (await me(carol.access_token)).referral.code
    await signIn('alice')
    const first = await accountOf('alice')
    await withdraw('alice')

    tick(3600)
    // The sign-up delegation step puts our signer on the (new) wallet again.
    wallets().addSigner(first.privyUserId)
    const again = await signIn('alice', code)
    const second = await accountOf('alice')
    expect(second.id).not.toBe(first.id)
    expect(second.subjectId).not.toBe(first.subjectId)
    expect(second.rejoined).toBe(true)
    const body = await me(again.access_token)
    expect(body.points_balance).toBe(0)
    expect(body.referral.referred).toBe(false)
    expect(await app.deps.db.select().from(referrals)).toHaveLength(0)
  })

  it('a withdrawn referrer gets nothing for a later referee', async () => {
    const alice = await signIn('alice')
    const code = (await me(alice.access_token)).referral.code
    const bob = await signIn('bob', code)
    await withdraw('alice')
    expect((await call('POST', '/api/v1/quests/mint-badge/participations', bob.access_token)).status).toBe(200)
    expect(await app.deps.db.select().from(referrals)).toMatchObject([{ status: 'void', voidReason: 'referrer_withdrawn' }])
  })
})
