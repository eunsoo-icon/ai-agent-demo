import 'server-only'

import { and, desc, eq, inArray, lt, or, sql } from 'drizzle-orm'
import { z } from 'zod'

import { assertWalletReady, findAccount, type Account } from '@/server/accounts/service'
import { recordAudit } from '@/server/audit/audit'
import type { Db } from '@/server/db/client'
import { accounts, FAILURE_CODES, MAX_PARTICIPATION_ATTEMPTS, PARTICIPATION_STATUSES, participations, quests } from '@/server/db/schema'
import { ApiError } from '@/server/http/errors'
import { createLogger } from '@/server/log'
import { enforce } from '@/server/ratelimit/limiter'
import { isKillSwitchOn } from '@/server/settings/settings'

import { explorerTxUrl, QUEST_CHAIN } from '../../../config/chains'
import { LIMITS } from '../../../config/limits'

import {
  isRetryable,
  reconcileParticipation,
  submitAttempt,
  type ExecutionDeps,
  type FailureCode,
  type Participation,
} from './reconcile'
import { unavailableReason } from './service'

// Joining a quest (FR-QST-03~05, design §6.3, §6.4, §6.6, §10.3). The agent API and the web page
// call the same joinQuest(); its only inputs are the account and the quest (NFR-SEC-01).

const log = createLogger('quests')

/** Signer state read from Privy is trusted this long (design §6.7 "캐시 10분"). */
export const SIGNER_CACHE_MS = 10 * 60 * 1000
/** A submitted participation is re-checked on read when its last check is older (design §6.5 path 3). */
export const LAZY_CHECK_MS = 5_000
export const POLL_AFTER_SECONDS = 5

const FAILURE_MESSAGES: Record<FailureCode, string> = {
  policy_denied: 'The wallet policy refused the transaction.',
  simulation_failed: 'The transaction would revert, so it was not sent.',
  reverted: 'The transaction ran but did not complete the quest.',
  provider_error: 'The wallet provider could not process the transaction.',
  expired: 'The request was not processed within 24 hours.',
  attempts_exhausted: 'All attempts for this quest are used.',
}

export const ParticipationSchema = z
  .object({
    id: z.string(),
    quest_id: z.string(),
    status: z.enum(PARTICIPATION_STATUSES),
    attempt: z.number().int().describe(`Attempt number, at most ${MAX_PARTICIPATION_ATTEMPTS}.`),
    reward_points: z.number().int().describe('Points this participation gives when confirmed. Points have no cash value.'),
    points_awarded: z.number().int().describe('Points credited; more than 0 only when confirmed.'),
    tx_hash: z.string().nullable(),
    explorer_url: z.string().nullable(),
    failure: z
      .object({ code: z.enum(FAILURE_CODES), message: z.string(), retryable: z.boolean() })
      .nullable()
      .describe('Why it failed. When retryable, POST to the quest again to start the next attempt.'),
    poll_after_seconds: z.number().int().optional().describe('Present while requested or submitted: check again after this.'),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .meta({ id: 'Participation' })

export type ParticipationDto = z.infer<typeof ParticipationSchema>

export const ParticipationListSchema = z
  .object({ participations: z.array(ParticipationSchema), next_cursor: z.string().nullable() })
  .meta({ id: 'ParticipationList' })

export function toParticipationDto(p: Participation): ParticipationDto {
  const open = p.status === 'requested' || p.status === 'submitted'
  const updated = [p.createdAt, p.submittedAt, p.confirmedAt, p.failedAt].filter((d): d is Date => d !== null)
  return {
    id: p.id,
    quest_id: p.questId,
    status: p.status,
    attempt: p.attempt,
    reward_points: p.rewardPoints,
    points_awarded: p.status === 'confirmed' ? p.rewardPoints : 0,
    tx_hash: p.txHash,
    explorer_url: p.txHash ? explorerTxUrl(QUEST_CHAIN, p.txHash) : null,
    failure:
      p.status === 'failed' && p.failureCode
        ? { code: p.failureCode, message: FAILURE_MESSAGES[p.failureCode], retryable: isRetryable(p) }
        : null,
    ...(open ? { poll_after_seconds: POLL_AFTER_SECONDS } : {}),
    created_at: p.createdAt.toISOString(),
    updated_at: new Date(Math.max(...updated.map((d) => d.getTime()))).toISOString(),
  }
}

export interface JoinInput {
  accountId: string
  questId: string
  via: 'agent' | 'web'
  clientId?: string
}

export interface JoinResult {
  participation: Participation
  /** True when this call started a new attempt. */
  started: boolean
}

const nowDate = (deps: Pick<ExecutionDeps, 'now'>) => new Date(deps.now() * 1000)

async function findParticipation(db: Db, subjectId: string, questId: string): Promise<Participation | null> {
  const [row] = await db
    .select()
    .from(participations)
    .where(and(eq(participations.subjectId, subjectId), eq(participations.questId, questId)))
    .limit(1)
  return row ?? null
}

/** Maps a quest that cannot be joined to its API error (design §6.1, §10.1.3). */
function notJoinable(reason: NonNullable<ReturnType<typeof unavailableReason>>): never {
  if (reason === 'cap_reached') throw new ApiError('quest_cap_reached', 'the quest has given out all its points')
  if (reason === 'gas_budget_exhausted') throw new ApiError('gas_budget_exhausted', 'the quest has used its gas budget')
  throw new ApiError('quest_not_active', `the quest is not open (${reason})`)
}

/** Our signer with our policy, from a 10-minute cache or Privy (design §5.4, §6.7, T-02-d). */
async function ensureWalletReady(deps: ExecutionDeps, account: Account, via: 'agent' | 'web'): Promise<void> {
  const now = nowDate(deps)
  const fresh = account.signerCheckedAt && now.getTime() - account.signerCheckedAt.getTime() < SIGNER_CACHE_MS
  if (account.signerState === 'active' && fresh) return
  const wallet = await deps.wallets.findUserWallet(account.privyUserId)
  const sameWallet = wallet !== null && wallet.walletId === account.walletId
  const state = sameWallet ? wallet.signerState : 'missing'
  await deps.db.update(accounts).set({ signerState: state, signerCheckedAt: now }).where(eq(accounts.id, account.id))
  if (wallet && !sameWallet) log.error('embedded wallet differs from the account wallet', { via })
  await assertWalletReady(deps.db, sameWallet ? wallet : null, via, now)
}

/** Pre-submit gas check: spent + (pending + this) × estimate ≤ budget (design §6.6). */
async function assertGasRoom(deps: ExecutionDeps, quest: typeof quests.$inferSelect): Promise<void> {
  const [row] = await deps.db
    .select({ n: sql<number>`count(*)::int` })
    .from(participations)
    .where(and(eq(participations.questId, quest.id), inArray(participations.status, ['requested', 'submitted'])))
  const needed = BigInt(quest.gasSpentWei) + BigInt(row.n + 1) * deps.gasEstimateWei
  if (needed > BigInt(quest.gasBudgetWei)) throw new ApiError('gas_budget_exhausted', 'the quest has used its gas budget')
}

class Raced extends Error {}

/**
 * Reserves the reward and creates the participation, or starts the next attempt of a failed one,
 * in one transaction (design §6.4 동시 요청, §6.6 예약).
 */
async function reserve(
  deps: ExecutionDeps,
  account: Account,
  quest: typeof quests.$inferSelect,
  input: JoinInput,
  previous: Participation | null,
): Promise<Participation> {
  const now = nowDate(deps)
  const reward = quest.rewardPoints
  return deps.db.transaction(async (tx) => {
    const reserved = await tx
      .update(quests)
      .set({ rewardReservedPoints: sql`${quests.rewardReservedPoints} + ${reward}` })
      .where(
        and(
          eq(quests.id, quest.id),
          eq(quests.status, 'active'),
          sql`${quests.startsAt} <= ${now}`,
          sql`(${quests.endsAt} IS NULL OR ${quests.endsAt} > ${now})`,
          sql`${quests.rewardReservedPoints} + ${quests.rewardPaidPoints} + ${reward} <= ${quests.rewardCapPoints}`,
        ),
      )
      .returning({ id: quests.id })
    if (reserved.length === 0) {
      const [fresh] = await tx.select().from(quests).where(eq(quests.id, quest.id)).limit(1)
      notJoinable(unavailableReason(fresh, now) ?? 'cap_reached')
    }
    const values = {
      status: 'requested' as const,
      rewardPoints: reward,
      walletAddress: account.walletAddress,
      requestedVia: input.via,
      clientId: input.clientId ?? null,
      failureCode: null,
      failedAt: null,
      submitStartedAt: null,
      lastCheckedAt: null,
      privyTransactionId: null,
      userOpHash: null,
      txHash: null,
    }
    let row: Participation | undefined
    if (previous) {
      ;[row] = await tx
        .update(participations)
        .set({ ...values, attempt: previous.attempt + 1 })
        .where(and(eq(participations.id, previous.id), eq(participations.status, 'failed'), eq(participations.attempt, previous.attempt)))
        .returning()
    } else {
      ;[row] = await tx
        .insert(participations)
        .values({ ...values, subjectId: account.subjectId, accountId: account.id, questId: quest.id, createdAt: now })
        .onConflictDoNothing({ target: [participations.subjectId, participations.questId] })
        .returning()
    }
    // Another request won the race: undo the reservation and answer with its participation.
    if (!row) throw new Raced()
    await recordAudit(tx, {
      type: 'quest.participation_requested',
      subjectId: account.subjectId,
      actor: input.via === 'agent' ? { type: 'agent', id: input.clientId } : { type: 'user', id: account.id },
      target: { type: 'participation', id: row.id },
      metadata: { questId: quest.id },
      at: now,
    })
    return row
  })
}

/** Waits up to confirmWait for the chain, reconciling at each interval (design §6.5 path 1). */
async function waitForOutcome(deps: ExecutionDeps, p: Participation): Promise<Participation> {
  let current = p
  const deadline = Date.now() + deps.confirmWait.totalMs
  while (current.status === 'submitted' && Date.now() < deadline) {
    await deps.sleep(deps.confirmWait.intervalMs)
    current = (await reconcileParticipation(deps, current.id)) ?? current
  }
  return current
}

/**
 * POST /quests/{id}/participations (design §10.3): idempotent on (account, quest). Returns the
 * existing result, or starts an attempt and waits briefly for the chain.
 */
export async function joinQuest(deps: ExecutionDeps, input: JoinInput): Promise<JoinResult> {
  const now = nowDate(deps)
  const [quest] = await deps.db.select().from(quests).where(and(eq(quests.id, input.questId), sql`${quests.status} <> 'draft'`)).limit(1)
  if (!quest) throw new ApiError('quest_not_found', 'no such quest')
  if (quest.kind === 'referral') throw new ApiError('invalid_request', 'Referral rewards are given automatically')
  const account = await findAccount(deps.db, input.accountId)
  if (!account) throw new ApiError('invalid_token', 'the access token is expired, revoked, or invalid')

  const existing = await findParticipation(deps.db, account.subjectId, quest.id)
  if (quest.kind === 'signup') {
    if (existing) return { participation: existing, started: false }
    throw new ApiError('quest_not_active', 'the sign-up reward is given only when the account is created')
  }

  await enforce(deps.db, LIMITS.participationsPerAccount, account.id, deps.now())
  if (existing && existing.status !== 'failed') {
    if (existing.status === 'confirmed') return { participation: existing, started: false }
    const current = (await reconcileParticipation(deps, existing.id)) ?? existing
    return { participation: await waitForOutcome(deps, current), started: false }
  }
  if (existing) {
    if (existing.failureCode === 'policy_denied') return { participation: existing, started: false }
    if (existing.attempt >= MAX_PARTICIPATION_ATTEMPTS) throw new ApiError('attempts_exhausted', 'all attempts for this quest are used')
  }

  if (await isKillSwitchOn(deps.db)) throw new ApiError('quest_not_active', 'quest execution is paused by the operator')
  const reason = unavailableReason(quest, now)
  if (reason) notJoinable(reason)
  await ensureWalletReady(deps, account, input.via)
  await assertGasRoom(deps, quest)
  await enforce(deps.db, LIMITS.sponsoredPerAccount, account.id, deps.now())

  let started: Participation
  try {
    started = await reserve(deps, account, quest, input, existing)
  } catch (err) {
    if (!(err instanceof Raced)) throw err
    const winner = await findParticipation(deps.db, account.subjectId, quest.id)
    if (!winner) throw err
    return { participation: winner, started: false }
  }
  log.info('participation requested', { questId: quest.id, attempt: started.attempt, via: input.via })
  const submitted = await submitAttempt(deps, started)
  return { participation: await waitForOutcome(deps, submitted), started: true }
}

/** One participation of this account, re-checked first when it is stale (design §6.5 path 3). */
export async function getParticipation(deps: ExecutionDeps, accountId: string, id: string): Promise<Participation> {
  const [row] = await deps.db
    .select()
    .from(participations)
    .where(and(eq(participations.id, id), eq(participations.accountId, accountId)))
    .limit(1)
  if (!row) throw new ApiError('participation_not_found', 'no such participation')
  return (await refreshIfStale(deps, row)) ?? row
}

export async function refreshIfStale(deps: ExecutionDeps, p: Participation): Promise<Participation | null> {
  const now = nowDate(deps)
  const stale = (d: Date | null, ms: number) => !d || now.getTime() - d.getTime() >= ms
  if (p.status === 'submitted' && stale(p.lastCheckedAt, LAZY_CHECK_MS)) return reconcileParticipation(deps, p.id)
  if (p.status === 'requested' && stale(p.submitStartedAt, 120_000)) return reconcileParticipation(deps, p.id)
  return p
}

const PAGE = 20

function encodeCursor(p: Participation): string {
  return Buffer.from(`${p.createdAt.toISOString()}|${p.id}`).toString('base64url')
}

function decodeCursor(cursor: string): { createdAt: Date; id: string } {
  const [at, id] = Buffer.from(cursor, 'base64url').toString().split('|')
  const createdAt = new Date(at)
  if (!id || !/^[0-9a-f-]{36}$/.test(id) || Number.isNaN(createdAt.getTime())) throw new ApiError('invalid_request', 'invalid cursor')
  return { createdAt, id }
}

/** GET /me/participations: newest first, `?status=` and cursor (design §10.3). */
export async function listParticipations(
  deps: ExecutionDeps,
  accountId: string,
  opts: { status?: string | null; cursor?: string | null },
): Promise<{ items: Participation[]; nextCursor: string | null }> {
  const status = opts.status ?? null
  if (status !== null && !(PARTICIPATION_STATUSES as readonly string[]).includes(status)) {
    throw new ApiError('invalid_request', `status must be one of ${PARTICIPATION_STATUSES.join(', ')}`)
  }
  const after = opts.cursor ? decodeCursor(opts.cursor) : null
  const rows = await deps.db
    .select()
    .from(participations)
    .where(
      and(
        eq(participations.accountId, accountId),
        status ? eq(participations.status, status as Participation['status']) : undefined,
        after
          ? or(
              lt(participations.createdAt, after.createdAt),
              and(eq(participations.createdAt, after.createdAt), lt(participations.id, after.id)),
            )
          : undefined,
      ),
    )
    .orderBy(desc(participations.createdAt), desc(participations.id))
    .limit(PAGE + 1)
  const page = rows.slice(0, PAGE)
  const items = await Promise.all(page.map(async (p) => (await refreshIfStale(deps, p)) ?? p))
  return { items, nextCursor: rows.length > PAGE ? encodeCursor(page[page.length - 1]) : null }
}
