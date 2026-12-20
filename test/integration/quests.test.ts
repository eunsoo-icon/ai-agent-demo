import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { QUESTS, type QuestDefinition } from '../../config/quests'

import { quests } from '@/server/db/schema'
import { ApiError } from '@/server/http/errors'
import { getQuest, listQuests } from '@/server/quests/service'
import { syncQuests, validateDefinitions } from '@/server/quests/sync'

import { createTestDb, type TestDb } from '../helpers/db'

// Quest definitions -> DB -> agent listing (FR-QST-01, FR-QST-02, FR-OPS-01; design §6.1).

const NOW = new Date('2027-02-01T00:00:00Z')

function def(over: Partial<QuestDefinition> = {}): QuestDefinition {
  return {
    id: 'mint-badge',
    kind: 'onchain',
    status: 'active',
    startsAt: '2027-01-01T00:00:00Z',
    endsAt: '2027-03-01T00:00:00Z',
    rewardPoints: 10,
    rewardCapPoints: 1000,
    template: 'badge-mint-v1',
    gasBudgetWei: '1000000000000000',
    title: { ko: '배지', en: 'Badge' },
    description: { ko: '설명', en: 'Description' },
    ...over,
  }
}

let t: TestDb

beforeEach(async () => {
  t = await createTestDb()
})

afterEach(async () => {
  await t.close()
})

describe('config/quests.ts', () => {
  it('is valid and holds the four MVP quests (FR-QST-07)', () => {
    expect(() => validateDefinitions(QUESTS)).not.toThrow()
    expect(QUESTS.map((q) => q.id).sort()).toEqual(['mint-badge', 'mock-swap', 'referral', 'signup'])
  })

  it('syncs into an empty database', async () => {
    const report = await syncQuests(t.db, QUESTS, NOW)
    expect(report.upserted).toHaveLength(4)
    expect(await t.db.select().from(quests)).toHaveLength(4)
  })
})

describe('syncQuests', () => {
  it('rejects a template on an off-chain quest and a missing one on an on-chain quest', () => {
    expect(() => validateDefinitions([def({ kind: 'signup' })])).toThrow(/template/)
    expect(() => validateDefinitions([def({ template: null })])).toThrow(/template/)
  })

  it('rejects duplicate ids and bad slugs', () => {
    expect(() => validateDefinitions([def(), def()])).toThrow(/twice/)
    expect(() => validateDefinitions([def({ id: 'Bad Id' })])).toThrow(/slug/)
  })

  it('updates definitions but never the counters the service owns', async () => {
    await syncQuests(t.db, [def()], NOW)
    await t.db.update(quests).set({ rewardReservedPoints: 30, rewardPaidPoints: 20, gasSpentWei: '5' }).where(eq(quests.id, 'mint-badge'))
    await syncQuests(t.db, [def({ rewardPoints: 15, title: { ko: '새', en: 'New' } })], NOW)
    const [row] = await t.db.select().from(quests)
    expect(row).toMatchObject({ rewardPoints: 15, rewardReservedPoints: 30, rewardPaidPoints: 20, gasSpentWei: '5' })
    expect(row.content.title.en).toBe('New')
  })

  it('reports quests that are in the database but no longer in the config', async () => {
    await syncQuests(t.db, [def(), def({ id: 'old-quest' })], NOW)
    const report = await syncQuests(t.db, [def()], NOW)
    expect(report.notInConfig).toEqual(['old-quest'])
  })

  it('refuses a cap below what is already reserved and paid', async () => {
    await syncQuests(t.db, [def()], NOW)
    await t.db.update(quests).set({ rewardReservedPoints: 500 }).where(eq(quests.id, 'mint-badge'))
    await expect(syncQuests(t.db, [def({ rewardCapPoints: 100 })], NOW)).rejects.toThrow()
  })
})

describe('listQuests', () => {
  it('hides drafts', async () => {
    await syncQuests(t.db, [def(), def({ id: 'hidden', status: 'draft' })], NOW)
    expect((await listQuests(t.db, NOW)).map((q) => q.id)).toEqual(['mint-badge'])
  })

  it('returns the English text and the agent-facing shape', async () => {
    await syncQuests(t.db, [def({ id: 'mock-swap', template: 'mock-dex-swap-v1', partner: { name: 'Mock Partner DEX', mock: true } })], NOW)
    const [q] = await listQuests(t.db, NOW)
    expect(q).toEqual({
      id: 'mock-swap',
      kind: 'onchain',
      title: 'Badge',
      description: 'Description',
      reward_points: 10,
      chain: { id: 84532, name: 'Base Sepolia' },
      status: 'active',
      starts_at: '2027-01-01T00:00:00.000Z',
      ends_at: '2027-03-01T00:00:00.000Z',
      joinable: true,
      unavailable_reason: null,
      partner: { name: 'Mock Partner DEX', mock: true },
    })
  })

  it('gives off-chain quests no chain', async () => {
    await syncQuests(t.db, [def({ id: 'signup', kind: 'signup', template: null })], NOW)
    expect((await listQuests(t.db, NOW))[0].chain).toBeNull()
  })

  it.each([
    ['not_started', def({ startsAt: '2027-03-01T00:00:00Z', endsAt: null })],
    ['ended', def({ endsAt: '2027-01-15T00:00:00Z' })],
    ['ended', def({ status: 'ended' })],
    ['paused', def({ status: 'paused' })],
    ['cap_reached', def({ rewardPoints: 10, rewardCapPoints: 5 })],
    ['gas_budget_exhausted', def({ gasBudgetWei: '0' })],
  ] as const)('marks %s quests as not joinable', async (reason, d) => {
    await syncQuests(t.db, [d], NOW)
    const [q] = await listQuests(t.db, NOW)
    expect(q.joinable).toBe(false)
    expect(q.unavailable_reason).toBe(reason)
  })

  it('reports a quest paused by the gas budget as gas_budget_exhausted', async () => {
    await syncQuests(t.db, [def()], NOW)
    await t.db.update(quests).set({ status: 'paused', pauseReason: 'gas_budget' })
    expect((await listQuests(t.db, NOW))[0].unavailable_reason).toBe('gas_budget_exhausted')
  })

  it('counts reserved and paid points against the cap', async () => {
    await syncQuests(t.db, [def({ rewardPoints: 10, rewardCapPoints: 100 })], NOW)
    await t.db.update(quests).set({ rewardReservedPoints: 50, rewardPaidPoints: 41 })
    expect((await listQuests(t.db, NOW))[0].unavailable_reason).toBe('cap_reached')
    await t.db.update(quests).set({ rewardPaidPoints: 40 })
    expect((await listQuests(t.db, NOW))[0].joinable).toBe(true)
  })
})

describe('getQuest', () => {
  it('returns a published quest', async () => {
    await syncQuests(t.db, [def()], NOW)
    expect((await getQuest(t.db, 'mint-badge', NOW)).id).toBe('mint-badge')
  })

  it('answers a missing or draft quest with quest_not_found', async () => {
    await syncQuests(t.db, [def({ status: 'draft' })], NOW)
    for (const id of ['mint-badge', 'nope']) {
      const e = await getQuest(t.db, id, NOW).catch((err: unknown) => err)
      expect((e as ApiError).code).toBe('quest_not_found')
    }
  })
})
