import 'server-only'

import { and, count, eq, ne, sql } from 'drizzle-orm'

import { recordAudit } from '@/server/audit/audit'
import type { Db } from '@/server/db/client'
import {
  accounts,
  participations,
  pointsLedger,
  quests,
  referrals,
  subjects,
  type REFERRAL_SOURCES,
  type REFERRAL_VOID_REASONS,
} from '@/server/db/schema'
import { ApiError } from '@/server/http/errors'
import { createLogger } from '@/server/log'
import { unavailableReason } from '@/server/quests/service'

// Referral attribution and reward (FR-REF-02, FR-REF-03, design §7.2). Attribution happens once per
// account, within 24 hours of sign-up and before any quest other than sign-up has started. The
// reward goes to the referrer when the referee first completes a quest other than sign-up.

const log = createLogger('referrals')

export const REFERRAL_QUEST_ID = 'referral'
export const REFERRAL_WINDOW_MS = 24 * 60 * 60 * 1000
const DEFAULT_MAX_REWARDED_PER_REFERRER = 10
/** Crockford Base32, 8 characters (design §7.2). */
export const REFERRAL_CODE = /^[0-9A-HJKMNP-TV-Z]{8}$/

export type ReferralSource = (typeof REFERRAL_SOURCES)[number]
type VoidReason = (typeof REFERRAL_VOID_REASONS)[number]
type Referee = Pick<typeof accounts.$inferSelect, 'subjectId' | 'createdAt' | 'rejoined'>

/** Upper-cases and checks the shape; null when it cannot be a referral code. */
export function normalizeReferralCode(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const code = input.trim().toUpperCase()
  return REFERRAL_CODE.test(code) ? code : null
}

const notAllowed = (why: string) => new ApiError('referral_not_allowed', why)

/**
 * Attributes `referee` to the owner of `code`. Throws referral_code_not_found when no active account
 * has the code (a withdrawn referrer's code is gone with the account), referral_not_allowed for a
 * rejoined account, the referee's own code, after the window, once another quest has started, or
 * when an attribution already exists.
 */
export async function attributeReferral(
  db: Db,
  input: { referee: Referee; code: string; source: ReferralSource; now: Date },
): Promise<string> {
  const { referee, now } = input
  const code = normalizeReferralCode(input.code)
  if (!code) throw new ApiError('referral_code_not_found', 'no account has this referral code')
  if (referee.rejoined) throw notAllowed('an account created again after withdrawal cannot be referred')
  if (now.getTime() - referee.createdAt.getTime() > REFERRAL_WINDOW_MS) {
    throw notAllowed('a referral code can be applied only within 24 hours of sign-up')
  }
  const [referrer] = await db.select({ subjectId: accounts.subjectId }).from(accounts).where(eq(accounts.referralCode, code)).limit(1)
  if (!referrer) throw new ApiError('referral_code_not_found', 'no account has this referral code')
  if (referrer.subjectId === referee.subjectId) throw notAllowed('your own referral code cannot be applied')

  const [started] = await db
    .select({ n: count() })
    .from(participations)
    .innerJoin(quests, eq(quests.id, participations.questId))
    .where(and(eq(participations.subjectId, referee.subjectId), ne(quests.kind, 'signup')))
  if (started.n > 0) throw notAllowed('a referral code can be applied only before starting a quest other than sign-up')

  const [row] = await db
    .insert(referrals)
    .values({ referrerSubjectId: referrer.subjectId, refereeSubjectId: referee.subjectId, source: input.source, attributedAt: now })
    .onConflictDoNothing({ target: referrals.refereeSubjectId })
    .returning({ id: referrals.id })
  if (!row) throw notAllowed('a referrer is already set for this account')
  await recordAudit(db, {
    type: 'referral.attributed',
    subjectId: referee.subjectId,
    actor: { type: 'system' },
    target: { type: 'referral', id: row.id },
    metadata: { referralId: row.id, source: input.source },
    at: now,
  })
  log.info('referral attributed', { source: input.source })
  return row.id
}

/** Whether this subject has a referrer (`/me` `referral.referred`). */
export async function isReferred(db: Db, subjectId: string): Promise<boolean> {
  const rows = await db.select({ id: referrals.id }).from(referrals).where(eq(referrals.refereeSubjectId, subjectId)).limit(1)
  return rows.length > 0
}

/**
 * Called inside the transaction that confirms a participation (design §7.2 보상). When this is the
 * referee's first confirmed quest other than sign-up, rewards the referrer once, or voids the
 * referral with the reason. Never runs twice for one referral: the status update is conditional.
 */
export async function settleReferral(tx: Db, refereeSubjectId: string, now: Date): Promise<void> {
  const [ref] = await tx
    .select()
    .from(referrals)
    .where(and(eq(referrals.refereeSubjectId, refereeSubjectId), eq(referrals.status, 'attributed')))
    .limit(1)
  if (!ref) return
  const [done] = await tx
    .select({ n: count() })
    .from(participations)
    .innerJoin(quests, eq(quests.id, participations.questId))
    .where(and(eq(participations.subjectId, refereeSubjectId), eq(participations.status, 'confirmed'), ne(quests.kind, 'signup')))
  if (done.n === 0) return

  const [referrer] = await tx
    .select({ anonymizedAt: subjects.anonymizedAt })
    .from(subjects)
    .where(eq(subjects.id, ref.referrerSubjectId))
    .limit(1)
  if (!referrer || referrer.anonymizedAt) return voidReferral(tx, ref.id, refereeSubjectId, 'referrer_withdrawn', now)

  const [quest] = await tx.select().from(quests).where(eq(quests.id, REFERRAL_QUEST_ID)).limit(1)
  if (!quest || quest.kind !== 'referral' || unavailableReason(quest, now) !== null) {
    return voidReferral(tx, ref.id, refereeSubjectId, 'referral_quest_unavailable', now)
  }
  const max = quest.content.referral?.maxRewardedPerReferrer ?? DEFAULT_MAX_REWARDED_PER_REFERRER
  const [rewarded] = await tx
    .select({ n: count() })
    .from(referrals)
    .where(and(eq(referrals.referrerSubjectId, ref.referrerSubjectId), eq(referrals.status, 'rewarded')))
  if (rewarded.n >= max) return voidReferral(tx, ref.id, refereeSubjectId, 'referrer_limit_reached', now)

  const reward = quest.rewardPoints
  const paid = await tx
    .update(quests)
    .set({ rewardPaidPoints: sql`${quests.rewardPaidPoints} + ${reward}` })
    .where(
      and(
        eq(quests.id, quest.id),
        sql`${quests.rewardReservedPoints} + ${quests.rewardPaidPoints} + ${reward} <= ${quests.rewardCapPoints}`,
      ),
    )
    .returning({ id: quests.id })
  if (paid.length === 0) return voidReferral(tx, ref.id, refereeSubjectId, 'referral_quest_unavailable', now)

  const [updated] = await tx
    .update(referrals)
    .set({ status: 'rewarded', rewardedAt: now })
    .where(and(eq(referrals.id, ref.id), eq(referrals.status, 'attributed')))
    .returning({ id: referrals.id })
  if (!updated) return
  if (reward > 0) {
    await tx.insert(pointsLedger).values({
      subjectId: ref.referrerSubjectId,
      delta: reward,
      reason: 'referral_reward',
      sourceType: 'referral',
      sourceId: ref.id,
      createdBy: 'system',
      createdAt: now,
    })
    await recordAudit(tx, {
      type: 'points.credited',
      subjectId: ref.referrerSubjectId,
      actor: { type: 'system' },
      target: { type: 'referral', id: ref.id },
      metadata: { delta: reward, reason: 'referral_reward', questId: quest.id },
      at: now,
    })
  }
  await recordAudit(tx, {
    type: 'referral.rewarded',
    subjectId: ref.referrerSubjectId,
    actor: { type: 'system' },
    target: { type: 'referral', id: ref.id },
    metadata: { referralId: ref.id },
    at: now,
  })
  log.info('referral rewarded', { rewardPoints: reward })
}

async function voidReferral(tx: Db, id: string, refereeSubjectId: string, reason: VoidReason, now: Date): Promise<void> {
  const [row] = await tx
    .update(referrals)
    .set({ status: 'void', voidReason: reason })
    .where(and(eq(referrals.id, id), eq(referrals.status, 'attributed')))
    .returning({ id: referrals.id })
  if (!row) return
  await recordAudit(tx, {
    type: 'referral.voided',
    subjectId: refereeSubjectId,
    actor: { type: 'system' },
    target: { type: 'referral', id },
    metadata: { referralId: id, reason },
    at: now,
  })
  log.info('referral voided', { reason })
}

/** Referrals a subject made, for `/me` and the web (design §7.2). */
export async function referralCounts(db: Db, referrerSubjectId: string): Promise<{ attributed: number; rewarded: number }> {
  const rows = await db
    .select({ status: referrals.status, n: count() })
    .from(referrals)
    .where(eq(referrals.referrerSubjectId, referrerSubjectId))
    .groupBy(referrals.status)
  const by = Object.fromEntries(rows.map((r) => [r.status, r.n]))
  return { attributed: (by.attributed ?? 0) + (by.rewarded ?? 0) + (by.void ?? 0), rewarded: by.rewarded ?? 0 }
}

