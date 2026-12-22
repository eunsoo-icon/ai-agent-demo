import 'server-only'

import { and, asc, eq, inArray, ne } from 'drizzle-orm'
import { z } from 'zod'

import { BASE_SEPOLIA_CHAIN_ID } from '@/server/config/env'
import type { Db } from '@/server/db/client'
import { accounts, PARTICIPATION_STATUSES, participations, quests, referrals } from '@/server/db/schema'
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
    my_status: z
      .enum([...PARTICIPATION_STATUSES, 'not_joined'])
      .optional()
      .describe('Your participation status. Present only with an access token that has quests:read.'),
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

export type MyStatus = NonNullable<QuestDto['my_status']>

export function toQuestDto(q: QuestRow, now: Date, myStatus?: MyStatus): QuestDto {
  const reason = unavailableReason(q, now)
  return {
    ...(myStatus ? { my_status: myStatus } : {}),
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

/**
 * Participation status per quest for one account: `my_status` in the API (design §10.3) and the
 * status the web pages show. The one place that knows a referral quest has no participation rows.
 */
export async function statusesFor(db: Db, accountId: string, questIds: string[]): Promise<Map<string, MyStatus>> {
  if (questIds.length === 0) return new Map()
  const rows = await db
    .select({ questId: participations.questId, status: participations.status })
    .from(participations)
    .where(and(eq(participations.accountId, accountId), inArray(participations.questId, questIds)))
  const out = new Map<string, MyStatus>(rows.map((r) => [r.questId, r.status]))
  // The referral quest has no participation rows: it is done once a referral of this account paid.
  const referralQuests = await db.select({ id: quests.id }).from(quests).where(and(eq(quests.kind, 'referral'), inArray(quests.id, questIds)))
  if (referralQuests.length > 0) {
    const paid = await db
      .select({ id: referrals.id })
      .from(referrals)
      .innerJoin(accounts, eq(accounts.subjectId, referrals.referrerSubjectId))
      .where(and(eq(accounts.id, accountId), eq(referrals.status, 'rewarded')))
      .limit(1)
    if (paid.length > 0) for (const q of referralQuests) out.set(q.id, 'confirmed')
  }
  return out
}

/** Published quests: everything except drafts. With `accountId`, each carries my_status. */
export async function listQuests(db: Db, now: Date, accountId?: string): Promise<QuestDto[]> {
  const rows = await db.select().from(quests).where(ne(quests.status, 'draft')).orderBy(asc(quests.startsAt), asc(quests.id))
  const mine = accountId ? await statusesFor(db, accountId, rows.map((q) => q.id)) : undefined
  return rows.map((q) => toQuestDto(q, now, mine ? (mine.get(q.id) ?? 'not_joined') : undefined))
}

export async function getQuest(db: Db, id: string, now: Date, accountId?: string): Promise<QuestDto> {
  const rows = await db
    .select()
    .from(quests)
    .where(and(eq(quests.id, id), ne(quests.status, 'draft')))
    .limit(1)
  if (!rows[0]) throw new ApiError('quest_not_found', 'no such quest')
  const mine = accountId ? await statusesFor(db, accountId, [id]) : undefined
  return toQuestDto(rows[0], now, mine ? (mine.get(id) ?? 'not_joined') : undefined)
}

export interface WebQuest {
  quest: QuestRow
  reason: QuestDto['unavailable_reason']
  /** What the page shows, the same as the API's `my_status`. */
  status: MyStatus
  /** The row behind an on-chain quest (tx hash, retry), null for others and before joining. */
  participation: typeof participations.$inferSelect | null
}

/** Published quests with this account's status and participation, for the web page (design §8.1 /me). */
export async function webQuests(db: Db, now: Date, accountId: string): Promise<WebQuest[]> {
  const rows = await db.select().from(quests).where(ne(quests.status, 'draft')).orderBy(asc(quests.startsAt), asc(quests.id))
  const statuses = await statusesFor(db, accountId, rows.map((q) => q.id))
  const mine = await db.select().from(participations).where(eq(participations.accountId, accountId))
  return rows.map((q) => ({
    quest: q,
    reason: unavailableReason(q, now),
    status: statuses.get(q.id) ?? 'not_joined',
    participation: mine.find((p) => p.questId === q.id) ?? null,
  }))
}
