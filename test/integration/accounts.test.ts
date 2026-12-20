import { eq, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { QuestDefinition } from '../../config/quests'

import { createAccount, identityHmacs } from '@/server/accounts/service'
import { AUDIT_METADATA, recordAudit, type AuditEventType } from '@/server/audit/audit'
import { FakeIdentityProvider } from '@/server/auth/identity'
import { accounts, auditEvents, participations, pointsLedger, quests, withdrawnIdentities } from '@/server/db/schema'
import { ApiError } from '@/server/http/errors'
import { accountForSession, approveConsent, DelegationConsentRequired, getConsentRequest } from '@/server/oauth/consent'
import { FakeWalletService } from '@/server/wallet/service'

import { FakeAgent } from '../fake-agent/agent'
import { createTestApp, ORIGIN, TEST_HMAC_KEYS, type TestApp } from '../helpers/app'

// Account creation (design §4.1, §4.5, §5.4) and the audit trail (design §11.4).
// T-02-d: a signer policy mismatch refuses the account. T-06-a/b/c: account and grant audit rows,
// append-only, and no personal data in metadata.

const NOW = Math.floor(new Date('2027-02-01T00:00:00Z').getTime() / 1000)
const AT = new Date(NOW * 1000)

const SIGNUP: QuestDefinition = {
  id: 'signup',
  kind: 'signup',
  status: 'active',
  startsAt: '2027-01-01T00:00:00Z',
  endsAt: null,
  rewardPoints: 100,
  rewardCapPoints: 150,
  template: null,
  gasBudgetWei: '0',
  title: { ko: '가입', en: 'Sign up' },
  description: { ko: '가입', en: 'Sign up.' },
}

let app: TestApp
let agent: FakeAgent

beforeEach(async () => {
  agent = await FakeAgent.create()
  agent.now = () => NOW
  app = await createTestApp(agent.fetchJson, { now: NOW, quests: [SIGNUP] })
})

afterEach(async () => {
  await app.close()
})

const wallets = new FakeWalletService()

async function create(name: string, opts: { hmacKeys?: ReadonlyMap<number, Buffer> | undefined } = {}) {
  const identity = FakeIdentityProvider.identityFor(name)
  return createAccount(
    app.deps.db,
    { identity, wallet: await wallets.findUserWallet(identity.privyUserId), via: 'web' },
    { hmacKeys: 'hmacKeys' in opts ? opts.hmacKeys : TEST_HMAC_KEYS, now: AT },
  )
}

async function code(p: Promise<unknown>): Promise<string> {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  )
  if (!(e instanceof ApiError)) throw new Error(`expected ApiError, got ${String(e)}`)
  return e.code
}

const events = async (type: AuditEventType) => app.deps.db.select().from(auditEvents).where(eq(auditEvents.eventType, type))

describe('wallet and signer checks (T-02-d, design §5.4)', () => {
  it('refuses an account when our signer carries another policy, and audits it', async () => {
    expect(await code(create('badpolicy-user'))).toBe('wallet_not_ready')
    expect(await app.deps.db.select().from(accounts)).toHaveLength(0)
    const [e] = await events('wallet.signer_policy_mismatch')
    expect(e).toMatchObject({ actorType: 'system', metadata: { signerState: 'policy_mismatch' } })
  })

  it('refuses an account without our signer or without a wallet, without a mismatch alarm', async () => {
    expect(await code(create('nosigner-user'))).toBe('wallet_not_ready')
    expect(await code(create('nowallet-user'))).toBe('wallet_not_ready')
    expect(await app.deps.db.select().from(accounts)).toHaveLength(0)
    expect(await events('wallet.signer_policy_mismatch')).toHaveLength(0)
  })

  it('leaves the consent request open when the wallet is not ready, so the User can retry', async () => {
    const { challenge } = await FakeAgent.pkce()
    const res = await app.fetch(new Request(agent.authorizeUrl(ORIGIN, { scopes: ['quests:read'], challenge, state: 's' })))
    const requestId = new URL(res.headers.get('location')!).searchParams.get('request')!
    const session = await app.webSignIn('badpolicy-retry')
    const p = approveConsent(app.deps, { requestId, session, approvedScopes: ['quests:read'], ip: '203.0.113.5', delegationAgreed: true })
    expect(await code(p)).toBe('wallet_not_ready')
    expect(await getConsentRequest(app.deps.db, requestId, NOW)).not.toBeNull()
  })

  it('needs the delegation consent before creating an account, but not for an existing one', async () => {
    const session = await app.webSignIn('careful')
    await expect(accountForSession(app.deps, session, { via: 'web', ip: '203.0.113.6', delegationAgreed: false })).rejects.toBeInstanceOf(
      DelegationConsentRequired,
    )
    expect(await app.deps.db.select().from(accounts)).toHaveLength(0)
    const created = await accountForSession(app.deps, session, { via: 'web', ip: '203.0.113.6', delegationAgreed: true })
    const again = await accountForSession(app.deps, await app.webSignIn('careful'), { via: 'web', ip: '203.0.113.6', delegationAgreed: false })
    expect(again.id).toBe(created.id)
  })
})

describe('createAccount (design §4.1)', () => {
  it('creates subject, account, signup reward and audit rows once', async () => {
    const first = await create('newbie')
    expect(first.created).toBe(true)
    expect(first.account).toMatchObject({ signerState: 'active', rejoined: false })
    expect(first.account.referralCode).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/)
    const again = await create('newbie')
    expect(again).toMatchObject({ created: false, account: { id: first.account.id } })

    const ledger = await app.deps.db.select().from(pointsLedger)
    expect(ledger.map((l) => [l.delta, l.reason])).toEqual([[100, 'quest_reward']])
    const [p] = await app.deps.db.select().from(participations)
    expect(p).toMatchObject({ questId: 'signup', status: 'confirmed', rewardPoints: 100 })
    const [q] = await app.deps.db.select().from(quests).where(eq(quests.id, 'signup'))
    expect(q.rewardPaidPoints).toBe(100)
  })

  it('stops the signup reward at the cap but still creates the account', async () => {
    await create('cap-1')
    const second = await create('cap-2') // 100 + 100 > 150
    expect(second.created).toBe(true)
    expect(await app.deps.db.select().from(pointsLedger)).toHaveLength(1)
    const [created] = (await events('account.created')).filter((e) => e.subjectId === second.account.subjectId)
    expect(created.metadata).toEqual({ via: 'web', rejoined: false, signupRewarded: false })
  })

  it('gives no signup reward to a Google account that withdrew before (D-15)', async () => {
    const identity = FakeIdentityProvider.identityFor('returner')
    const [hmac] = identityHmacs(TEST_HMAC_KEYS, identity.googleSubject)
    await app.deps.db.insert(withdrawnIdentities).values({ identityHmac: hmac, keyVersion: 1, withdrawnOn: '2027-01-15' })
    const { account } = await create('returner')
    expect(account.rejoined).toBe(true)
    expect(await app.deps.db.select().from(pointsLedger)).toHaveLength(0)
  })

  it('refuses to create accounts when no identity key is configured', async () => {
    await expect(create('nokeys', { hmacKeys: undefined })).rejects.toThrow(/IDENTITY_HMAC_KEYS/)
    expect(await app.deps.db.select().from(accounts)).toHaveLength(0)
  })

  it('limits new accounts per network address (design §12.1)', async () => {
    for (const name of ['ip-1', 'ip-2', 'ip-3']) {
      await accountForSession(app.deps, await app.webSignIn(name), { via: 'web', ip: '198.51.100.20', delegationAgreed: true })
    }
    const p = accountForSession(app.deps, await app.webSignIn('ip-4'), { via: 'web', ip: '198.51.100.20', delegationAgreed: true })
    expect(await code(p)).toBe('rate_limited')
    // Signing in to an existing account is not limited.
    await accountForSession(app.deps, await app.webSignIn('ip-1'), { via: 'web', ip: '198.51.100.20', delegationAgreed: false })
  })
})

describe('audit trail (T-06)', () => {
  it('T-06-a: records account creation and agent connect', async () => {
    const { challenge } = await FakeAgent.pkce()
    const res = await app.fetch(new Request(agent.authorizeUrl(ORIGIN, { scopes: ['quests:read'], challenge, state: 's' })))
    const requestId = new URL(res.headers.get('location')!).searchParams.get('request')!
    await approveConsent(app.deps, {
      requestId,
      session: await app.webSignIn('audited'),
      approvedScopes: ['quests:read'],
      ip: '203.0.113.7',
      delegationAgreed: true,
    })
    const [acct] = await app.deps.db.select().from(accounts)
    const rows = await app.deps.db.select().from(auditEvents).where(eq(auditEvents.subjectId, acct.subjectId))
    const byType = Object.fromEntries(rows.map((r) => [r.eventType, r]))
    expect(byType['account.created']).toMatchObject({
      actorType: 'agent',
      actorId: agent.clientId,
      metadata: { via: 'agent', rejoined: false, signupRewarded: true },
    })
    expect(byType['wallet.signer_added']).toMatchObject({ metadata: { signerState: 'active' } })
    expect(byType['agent.connected']).toMatchObject({ actorType: 'user', actorId: acct.id, metadata: { scopes: ['quests:read'] } })
    expect(byType['quest.participation_confirmed']).toBeDefined()
    expect(byType['points.credited']).toBeDefined()
  })

  it('T-06-b: audit rows cannot be changed or removed', async () => {
    await create('immutable')
    const db = app.deps.db
    await expect(db.execute(sql`UPDATE audit_events SET event_type = 'account.withdrawn'`)).rejects.toThrow()
    await expect(db.execute(sql`DELETE FROM audit_events`)).rejects.toThrow()
    await expect(db.execute(sql`TRUNCATE audit_events`)).rejects.toThrow()
    expect((await db.select().from(auditEvents)).length).toBeGreaterThan(0)
  })

  it('T-06-c: no metadata schema has a field for personal data, and extra fields are refused', async () => {
    const personal = /email|privy|google|poppy|user_?id|userid|ip|token|address|name/i
    for (const [type, schema] of Object.entries(AUDIT_METADATA)) {
      for (const key of Object.keys(schema.shape)) expect(key, `${type}.${key}`).not.toMatch(personal)
    }
    await expect(
      recordAudit(app.deps.db, {
        type: 'account.created',
        actor: { type: 'system' },
        target: { type: 'account' },
        metadata: { via: 'web', rejoined: false, signupRewarded: false, email: 'a@example.test' } as never,
      }),
    ).rejects.toThrow()
    // Nothing a test user is known by ended up in any stored row.
    await create('secretive')
    const dump = JSON.stringify(await app.deps.db.select().from(auditEvents))
    const id = FakeIdentityProvider.identityFor('secretive')
    for (const v of [id.email, id.privyUserId, id.googleSubject]) expect(dump).not.toContain(v)
  })
})
