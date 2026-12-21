import { eq, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { QuestDefinition } from '../../config/quests'

import { apiUsageHourly, auditEvents, quests, referrals, subjects } from '@/server/db/schema'
import { applyQuestSync, diffQuests, formatQuestDiff } from '@/server/ops/questSync'
import { formatOpsReport, opsReport, parseSince } from '@/server/ops/report'
import { syncQuests } from '@/server/quests/sync'

import { createTestDb, type TestDb } from '../helpers/db'

// Operator scripts (FR-OPS-01~04, SC-04, design §12.3): quests:sync and ops:report.

const NOW = new Date('2027-02-01T12:00:00Z')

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
const SWAP: QuestDefinition = { ...BADGE, id: 'mock-swap', template: 'mock-dex-swap-v1', partner: { name: 'MockDEX', mock: true } }

let t: TestDb

beforeEach(async () => {
  t = await createTestDb()
})

afterEach(async () => {
  await t.close()
})

const auditTypes = async () => (await t.db.select().from(auditEvents)).map((e) => [e.eventType, e.targetId, e.actorId])

describe('quests:sync (FR-OPS-01)', () => {
  it('shows new, changed and unknown quests, and applies them with one audit event each', async () => {
    await syncQuests(t.db, [BADGE], NOW)
    await t.db.insert(quests).values({ ...(await t.db.select().from(quests))[0], id: 'old-quest' })

    const next = [{ ...BADGE, rewardPoints: 120, title: { ko: '배지', en: 'Badge!' } }, SWAP]
    const diff = await diffQuests(t.db, next)
    expect(diff.changes).toEqual([
      {
        id: 'mint-badge',
        change: 'changed',
        fields: {
          rewardPoints: [100, 120],
          content: [
            { title: BADGE.title, description: BADGE.description },
            { title: { ko: '배지', en: 'Badge!' }, description: BADGE.description },
          ],
        },
      },
      { id: 'mock-swap', change: 'new', fields: {} },
    ])
    expect(diff.notInConfig).toEqual(['old-quest'])
    const text = formatQuestDiff(diff)
    expect(text).toContain('rewardPoints: 100 -> 120')
    expect(text).toContain('+ mock-swap (new)')
    expect(text).toContain('old-quest')
    // Showing the diff changes nothing.
    expect((await t.db.select().from(quests).where(eq(quests.id, 'mint-badge')))[0].rewardPoints).toBe(100)

    await applyQuestSync(t.db, next, 'ops', NOW)
    expect((await t.db.select().from(quests).where(eq(quests.id, 'mint-badge')))[0].rewardPoints).toBe(120)
    expect(await auditTypes()).toEqual([
      ['quest.updated', 'mint-badge', 'ops'],
      ['quest.updated', 'mock-swap', 'ops'],
    ])

    // Running it again finds nothing and writes nothing.
    const later = new Date(NOW.getTime() + 3600_000)
    const again = await applyQuestSync(t.db, next, 'ops', later)
    expect(again.changes).toEqual([])
    expect(again.unchanged).toEqual(['mint-badge', 'mock-swap'])
    expect(formatQuestDiff(again)).toContain('No changes.')
    expect(await auditTypes()).toHaveLength(2)
    for (const q of await t.db.select().from(quests)) expect(q.updatedAt).not.toEqual(later)
  })

  it('treats a quest the service paused for gas as a change, so syncing resumes it (design §6.6)', async () => {
    await syncQuests(t.db, [BADGE], NOW)
    await t.db.update(quests).set({ status: 'paused', pauseReason: 'gas_budget_exhausted' }).where(eq(quests.id, 'mint-badge'))
    const diff = await diffQuests(t.db, [BADGE])
    expect(diff.changes).toEqual([{ id: 'mint-badge', change: 'changed', fields: { status: ['paused (gas_budget_exhausted)', 'active'] } }])
    await applyQuestSync(t.db, [BADGE], 'ops', NOW)
    expect((await t.db.select().from(quests))[0]).toMatchObject({ status: 'active', pauseReason: null })
  })

  it('never touches the counters and refuses invalid definitions before writing', async () => {
    await syncQuests(t.db, [BADGE], NOW)
    await t.db.update(quests).set({ rewardPaidPoints: 300, gasSpentWei: '42' }).where(eq(quests.id, 'mint-badge'))
    await applyQuestSync(t.db, [{ ...BADGE, rewardPoints: 1 }], 'ops', NOW)
    expect((await t.db.select().from(quests))[0]).toMatchObject({ rewardPoints: 1, rewardPaidPoints: 300, gasSpentWei: '42' })

    await expect(diffQuests(t.db, [BADGE, BADGE])).rejects.toThrow(/listed twice/)
    await expect(applyQuestSync(t.db, [BADGE, BADGE], 'ops', NOW)).rejects.toThrow(/listed twice/)
    await expect(applyQuestSync(t.db, [{ ...BADGE, rewardPoints: 7 }, { ...SWAP, template: null }], 'ops', NOW)).rejects.toThrow(/template/)
    expect((await t.db.select().from(quests))[0].rewardPoints).toBe(1)
    expect(await auditTypes()).toHaveLength(1)
  })
})

describe('ops:report (FR-OPS-02, FR-OPS-04, SC-04)', () => {
  it('reports requests and error rates per agent and subject in the window, gas against budgets and referrals', async () => {
    await syncQuests(t.db, [BADGE, SWAP], NOW)
    await t.db.update(quests).set({ gasSpentWei: '2500000000000000' }).where(eq(quests.id, 'mint-badge'))
    // Raw SQL, the way operators set it (src/server/settings/settings.ts).
    await t.db.execute(sql.raw(`INSERT INTO settings (key, value) VALUES ('global_gas_budget_wei', '"100000000000000000"')`))
    const bucket = new Date('2027-02-01T11:00:00Z')
    await t.db.insert(apiUsageHourly).values([
      { bucket, clientId: 'https://a.example/agent.json', subjectKey: 's-1', route: 'GET /api/v1/me', ok: 6, clientError: 3, serverError: 1 },
      { bucket, clientId: 'https://a.example/agent.json', subjectKey: '-', route: 'GET /api/v1/quests', ok: 10 },
      { bucket, clientId: '-', subjectKey: '-', route: 'GET /api/v1/quests', clientError: 2 },
      // Outside the window.
      { bucket: new Date('2027-01-30T00:00:00Z'), clientId: 'https://old.example/agent.json', subjectKey: 's-2', route: 'GET /api/v1/me', ok: 99 },
    ])
    const [s1, s2, s3, s4, s5] = await t.db
      .insert(subjects)
      .values([{ handle: 'h-1' }, { handle: 'h-2' }, { handle: 'h-3' }, { handle: 'h-4' }, { handle: 'h-5' }])
      .returning()
    await t.db.insert(referrals).values([
      { referrerSubjectId: s1.id, refereeSubjectId: s2.id, source: 'consent', attributedAt: NOW, status: 'rewarded', rewardedAt: NOW },
      { referrerSubjectId: s1.id, refereeSubjectId: s3.id, source: 'api', attributedAt: NOW },
      { referrerSubjectId: s1.id, refereeSubjectId: s4.id, source: 'link', attributedAt: NOW, status: 'void', voidReason: 'referrer_withdrawn' },
      // Before the window.
      { referrerSubjectId: s1.id, refereeSubjectId: s5.id, source: 'api', attributedAt: new Date('2027-01-20T00:00:00Z') },
    ])

    const r = await opsReport(t.db, parseSince('24h', NOW))
    expect(r.byClient).toEqual([
      { key: 'https://a.example/agent.json', requests: 20, clientErrorRate: 0.15, serverErrorRate: 0.05 },
      { key: '-', requests: 2, clientErrorRate: 1, serverErrorRate: 0 },
    ])
    expect(r.bySubject.map((l) => [l.key, l.requests])).toEqual([
      ['-', 12],
      ['s-1', 10],
    ])
    expect(r.gas).toEqual([
      { questId: 'mint-badge', status: 'active', spentWei: 2_500_000_000_000_000n, budgetWei: 10_000_000_000_000_000n, percent: 25 },
      { questId: 'mock-swap', status: 'active', spentWei: 0n, budgetWei: 10_000_000_000_000_000n, percent: 0 },
    ])
    expect(r.gasTotal).toEqual({ spentWei: 2_500_000_000_000_000n, budgetWei: 100_000_000_000_000_000n, percent: 2.5 })
    expect(r.referrals).toEqual({ attributed: 3, rewarded: 1, void: { referrer_withdrawn: 1 } })

    const text = formatOpsReport(r)
    expect(text).toMatch(/https:\/\/a\.example\/agent\.json +20 +15\.0% +5\.0%/)
    expect(text).toContain('total 0.002500 ETH of 0.100000 ETH (2.5%)')
    expect(text).toContain('attributed 3, rewarded 1, void referrer_withdrawn 1')
    expect(text).not.toContain('old.example')
  })

  it('says so when there is no global gas budget', async () => {
    const r = await opsReport(t.db, parseSince('7d', NOW))
    expect(r.gasTotal.budgetWei).toBeNull()
    expect(formatOpsReport(r)).toContain('(no global budget)')
  })

  it('parses --since', () => {
    expect(parseSince('90m', NOW)).toEqual(new Date('2027-02-01T10:30:00Z'))
    expect(parseSince('7d', NOW)).toEqual(new Date('2027-01-25T12:00:00Z'))
    for (const bad of ['24', 'h', '-1h', '1w', '99999d']) expect(() => parseSince(bad, NOW), bad).toThrow()
  })
})
