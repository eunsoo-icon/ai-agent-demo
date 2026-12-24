import { eq, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { accounts, deviceAuthorizations, oauthGrants, participations, pointsLedger, quests, subjects } from '@/server/db/schema'

import { createTestAccount } from '../../helpers/accounts'
import { createTestDb, type TestDb } from '../../helpers/db'

let t: TestDb

beforeEach(async () => {
  t = await createTestDb()
})

afterEach(async () => {
  await t.close()
})

async function newSubject(handle = `quester-${Math.random().toString(36).slice(2, 8)}`) {
  const [row] = await t.db.insert(subjects).values({ handle }).returning()
  return row
}

async function newQuest(overrides: Partial<typeof quests.$inferInsert> = {}) {
  const [row] = await t.db
    .insert(quests)
    .values({
      id: 'mint-badge',
      kind: 'onchain',
      status: 'active',
      startsAt: new Date('2026-12-01T00:00:00Z'),
      rewardPoints: 10,
      rewardCapPoints: 100,
      templateId: 'badge-mint-v1',
      content: { title: { ko: '배지', en: 'Badge' }, description: { ko: '설명', en: 'Description' } },
      ...overrides,
    })
    .returning()
  return row
}

async function credit(subjectId: string, sourceId: string, delta = 10) {
  const [row] = await t.db
    .insert(pointsLedger)
    .values({ subjectId, delta, reason: 'quest_reward', sourceType: 'participation', sourceId, createdBy: 'system' })
    .returning()
  return row
}

/** Postgres reports constraint and trigger failures on the cause of drizzle's wrapped error. */
async function pgError(p: Promise<unknown>): Promise<string> {
  try {
    await p
  } catch (err) {
    const e = err as { message?: string; cause?: { message?: string } }
    return `${e.message ?? ''} ${e.cause?.message ?? ''}`
  }
  throw new Error('expected the statement to fail')
}

describe('migrations', () => {
  it('apply to an empty database and create the P1 tables', async () => {
    const res = await t.client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    )
    expect(res.rows.map((r) => r.table_name)).toEqual(
      expect.arrayContaining(['accounts', 'participations', 'points_ledger', 'quests', 'subjects']),
    )
  })
})

describe('points_ledger is append-only (FR-RWD-01, K-09)', () => {
  it('accepts inserts and sums balances', async () => {
    const s = await newSubject()
    await credit(s.id, 'p-1', 10)
    await credit(s.id, 'p-2', 5)
    const [{ balance }] = await t.db
      .select({ balance: sql<number>`sum(${pointsLedger.delta})::int` })
      .from(pointsLedger)
      .where(eq(pointsLedger.subjectId, s.id))
    expect(balance).toBe(15)
  })

  it('rejects UPDATE', async () => {
    const s = await newSubject()
    const row = await credit(s.id, 'p-1')
    const msg = await pgError(t.db.update(pointsLedger).set({ delta: 999 }).where(eq(pointsLedger.id, row.id)))
    expect(msg).toContain('points_ledger is append-only: UPDATE')
  })

  it('rejects DELETE', async () => {
    const s = await newSubject()
    const row = await credit(s.id, 'p-1')
    const msg = await pgError(t.db.delete(pointsLedger).where(eq(pointsLedger.id, row.id)))
    expect(msg).toContain('points_ledger is append-only: DELETE')
  })

  it('rejects TRUNCATE', async () => {
    const s = await newSubject()
    await credit(s.id, 'p-1')
    const msg = await pgError(t.db.execute(sql`TRUNCATE points_ledger`))
    expect(msg).toContain('points_ledger is append-only: TRUNCATE')
  })

  it('keeps rows unchanged after a rejected change', async () => {
    const s = await newSubject()
    const row = await credit(s.id, 'p-1', 10)
    await pgError(t.db.update(pointsLedger).set({ delta: 999 }).where(eq(pointsLedger.id, row.id)))
    const [after] = await t.db.select().from(pointsLedger).where(eq(pointsLedger.id, row.id))
    expect(after.delta).toBe(10)
  })

  it('pays a source at most once (FR-QST-04)', async () => {
    const s = await newSubject()
    await credit(s.id, 'p-1')
    const msg = await pgError(credit(s.id, 'p-1'))
    expect(msg).toContain('ledger_source_uk')
  })

  it('rejects zero deltas and adjustments without a note', async () => {
    const s = await newSubject()
    expect(await pgError(credit(s.id, 'p-1', 0))).toContain('ledger_delta_ck')
    const noNote = t.db.insert(pointsLedger).values({
      subjectId: s.id,
      delta: -5,
      reason: 'adjustment',
      sourceType: 'operator',
      sourceId: 'adj-1',
      createdBy: 'operator',
    })
    expect(await pgError(noNote)).toContain('ledger_adjustment_note_ck')
  })

  it('survives withdrawal: the account row goes, ledger rows stay (D-12)', async () => {
    const s = await newSubject()
    await t.db.insert(accounts).values({
      subjectId: s.id,
      privyUserId: 'did:privy:1',
      walletId: 'w-1',
      walletAddress: '0x0000000000000000000000000000000000000001',
      signerState: 'active',
      referralCode: 'ABCD2345',
    })
    await credit(s.id, 'p-1')
    await t.db.delete(accounts).where(eq(accounts.subjectId, s.id))
    await t.db.update(subjects).set({ anonymizedAt: new Date() }).where(eq(subjects.id, s.id))
    const rows = await t.db.select().from(pointsLedger).where(eq(pointsLedger.subjectId, s.id))
    expect(rows).toHaveLength(1)
  })
})

describe('quests constraints (FR-QST-06)', () => {
  it('rejects reservations beyond the reward cap', async () => {
    await newQuest({ rewardCapPoints: 20 })
    const msg = await pgError(
      t.db.update(quests).set({ rewardReservedPoints: 15, rewardPaidPoints: 10 }).where(eq(quests.id, 'mint-badge')),
    )
    expect(msg).toContain('quests_reward_cap_ck')
  })

  it('requires a template for on-chain quests and forbids one elsewhere', async () => {
    expect(await pgError(newQuest({ templateId: null }))).toContain('quests_template_ck')
    expect(
      await pgError(newQuest({ id: 'signup', kind: 'signup', templateId: 'badge-mint-v1' })),
    ).toContain('quests_template_ck')
  })

  it('rejects an end before the start', async () => {
    const msg = await pgError(newQuest({ endsAt: new Date('2026-11-01T00:00:00Z') }))
    expect(msg).toContain('quests_period_ck')
  })
})

describe('participations constraints (FR-QST-04, NFR-REL-01)', () => {
  it('allows one participation per subject and quest', async () => {
    const s = await newSubject()
    await newQuest()
    const row = { subjectId: s.id, questId: 'mint-badge', status: 'requested' as const, rewardPoints: 10, requestedVia: 'agent' as const }
    await t.db.insert(participations).values(row)
    expect(await pgError(t.db.insert(participations).values(row))).toContain('participations_subject_quest_uk')
  })

  it('limits attempts to 3 and status to the state machine values', async () => {
    const s = await newSubject()
    await newQuest()
    const base = { subjectId: s.id, questId: 'mint-badge', rewardPoints: 10, requestedVia: 'agent' as const }
    expect(await pgError(t.db.insert(participations).values({ ...base, status: 'requested', attempt: 4 }))).toContain(
      'participations_attempt_ck',
    )
    const badStatus = t.db.execute(
      sql`INSERT INTO participations (subject_id, quest_id, status, reward_points, requested_via) VALUES (${s.id}, 'mint-badge', 'done', 10, 'agent')`,
    )
    expect(await pgError(badStatus)).toContain('participations_status_ck')
  })

  it('clears the account link but keeps the participation on withdrawal', async () => {
    const s = await newSubject()
    await newQuest()
    const [acc] = await t.db
      .insert(accounts)
      .values({
        subjectId: s.id,
        privyUserId: 'did:privy:2',
        walletId: 'w-2',
        walletAddress: '0x0000000000000000000000000000000000000002',
        signerState: 'active',
        referralCode: 'EFGH6789',
      })
      .returning()
    const [p] = await t.db
      .insert(participations)
      .values({ subjectId: s.id, accountId: acc.id, questId: 'mint-badge', status: 'confirmed', rewardPoints: 10, requestedVia: 'web' })
      .returning()
    await t.db.delete(accounts).where(eq(accounts.id, acc.id))
    const [after] = await t.db.select().from(participations).where(eq(participations.id, p.id))
    expect(after.accountId).toBeNull()
  })
})

describe('device sign-in constraints (design §18.7.6)', () => {
  const request = { deviceCodeHash: 'd', userCodeHash: 'u', scopes: ['quests:read'], createdAt: new Date(), expiresAt: new Date(Date.now() + 600_000), intervalSec: 5 }

  it('gives an expiry to device connections and only to them', async () => {
    const a = await createTestAccount(t.db, 'grants')
    const grant = { accountId: a.id, clientId: 'c', scopes: ['quests:read'] }
    expect(await pgError(t.db.insert(oauthGrants).values({ ...grant, kind: 'device' }))).toContain('grants_kind_ck')
    expect(await pgError(t.db.insert(oauthGrants).values({ ...grant, expiresAt: new Date() }))).toContain('grants_kind_ck')
    const [plain] = await t.db.insert(oauthGrants).values(grant).returning()
    expect(plain.kind).toBe('poppy')
  })

  it('refuses an approval without an account, scopes and a duration, and a token without an approval', async () => {
    const values = (over: object) => t.db.insert(deviceAuthorizations).values({ ...request, ...over })
    expect(await pgError(values({ decision: 'approved', decidedAt: new Date() }))).toContain('device_approved_ck')
    expect(await pgError(values({ issuedAt: new Date() }))).toContain('device_issued_ck')
    await values({})
  })
})
