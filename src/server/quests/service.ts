import 'server-only'

import { and, asc, eq, ne } from 'drizzle-orm'
import { z } from 'zod'

import { BASE_SEPOLIA_CHAIN_ID } from '@/server/config/env'
import type { Db } from '@/server/db/client'
import { quests } from '@/server/db/schema'
import { ApiError } from '@/server/http/errors'

// Quest listing for agents (FR-QST-01, FR-QST-02; design §6.1, §10.3). English only (D-02).

export const UNAVAILABLE_REASONS = [
  'not_started',
  'ended',
  'paused',
  'cap_reached',
  'gas_budget_exhausted',
  'already_completed',
  'wallet_not_ready',
] as const

export const QuestSchema = z
  .object({
    id: z.string().describe('Stable quest slug.'),
    kind: z.enum(['signup', 'onchain', 'referral']),
    title: z.string(),
    description: z.string(),
    reward_points: z.number().int().nonnegative().describe('Points for one completion. Points have no cash value.'),
    chain: z
      .object({ id: z.number().int(), name: z.string() })
      .nullable()
      .describe('Testnet the quest runs on; null for off-chain quests.'),
    status: z.enum(['active', 'paused', 'ended']),
    starts_at: z.string().describe('RFC 3339.'),
    ends_at: z.string().nullable().describe('RFC 3339, or null when open-ended.'),
    joinable: z.boolean(),
    unavailable_reason: z.enum(UNAVAILABLE_REASONS).nullable(),
    partner: z
      .object({ name: z.string(), mock: z.boolean() })
      .nullable()
      .describe('Partner shown with the quest. `mock: true` means a test stand-in, not a real company.'),
  })
  .meta({ id: 'Quest' })

export type QuestDto = z.infer<typeof QuestSchema>

const CHAIN = { id: BASE_SEPOLIA_CHAIN_ID, name: 'Base Sepolia' }

type QuestRow = typeof quests.$inferSelect

/** Why a signed-out caller cannot join right now, or null (design §6.1). */
export function unavailableReason(q: QuestRow, now: Date): QuestDto['unavailable_reason'] {
  if (q.status === 'ended') return 'ended'
  if (q.status === 'paused') return q.pauseReason === 'gas_budget' ? 'gas_budget_exhausted' : 'paused'
  if (q.status !== 'active') return 'paused'
  if (now < q.startsAt) return 'not_started'
  if (q.endsAt && now >= q.endsAt) return 'ended'
  if (q.rewardReservedPoints + q.rewardPaidPoints + q.rewardPoints > q.rewardCapPoints) return 'cap_reached'
  if (q.kind === 'onchain' && BigInt(q.gasSpentWei) >= BigInt(q.gasBudgetWei)) return 'gas_budget_exhausted'
  return null
}

export function toQuestDto(q: QuestRow, now: Date): QuestDto {
  const reason = unavailableReason(q, now)
  return {
    id: q.id,
    kind: q.kind,
    title: q.content.title.en,
    description: q.content.description.en,
    reward_points: q.rewardPoints,
    chain: q.kind === 'onchain' ? CHAIN : null,
    status: q.status as QuestDto['status'],
    starts_at: q.startsAt.toISOString(),
    ends_at: q.endsAt ? q.endsAt.toISOString() : null,
    joinable: reason === null,
    unavailable_reason: reason,
    partner: q.content.partner ?? null,
  }
}

/** Published quests: everything except drafts. */
export async function listQuests(db: Db, now: Date): Promise<QuestDto[]> {
  const rows = await db.select().from(quests).where(ne(quests.status, 'draft')).orderBy(asc(quests.startsAt), asc(quests.id))
  return rows.map((q) => toQuestDto(q, now))
}

export async function getQuest(db: Db, id: string, now: Date): Promise<QuestDto> {
  const rows = await db
    .select()
    .from(quests)
    .where(and(eq(quests.id, id), ne(quests.status, 'draft')))
    .limit(1)
  if (!rows[0]) throw new ApiError('quest_not_found', 'no such quest')
  return toQuestDto(rows[0], now)
}
