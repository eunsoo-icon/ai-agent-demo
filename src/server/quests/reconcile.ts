import 'server-only'

import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import type { Address, Hex } from 'viem'

import { recordAudit } from '@/server/audit/audit'
import type { ChainContracts } from '@/server/chain/contracts'
import { ProviderUnavailableError, type ProviderTransaction, type TxExecutor } from '@/server/chain/executor'
import type { ChainReader } from '@/server/chain/reader'
import { templateFor, verifyReceipt } from '@/server/chain/templates'
import type { Db } from '@/server/db/client'
import { accounts, FAILURE_CODES, MAX_PARTICIPATION_ATTEMPTS, participations, pointsLedger, quests } from '@/server/db/schema'
import { ApiError } from '@/server/http/errors'
import { createLogger } from '@/server/log'
import { settleReferral } from '@/server/referrals/service'
import { globalGasBudgetWei } from '@/server/settings/settings'
import type { WalletService } from '@/server/wallet/service'

// Participation state machine (design §6.3), Privy idempotency (§6.4), confirmation (§6.5) and
// gas budget auto-pause (§6.6). Every transition is an UPDATE conditioned on the previous status
// and attempt, so the four confirmation paths can run the same function at once.

const log = createLogger('quests')

export type Participation = typeof participations.$inferSelect
export type FailureCode = (typeof FAILURE_CODES)[number]

export interface ExecutionDeps {
  db: Db
  wallets: WalletService
  executor: TxExecutor
  chain: ChainReader
  contracts: ChainContracts
  /** Pre-submit gas reservation per pending execution (design §6.6). */
  gasEstimateWei: bigint
  /** POST waits this long for confirmation, polling at the interval (design §6.5 path 1). */
  confirmWait: { totalMs: number; intervalMs: number }
  sleep: (ms: number) => Promise<void>
  /** Our signer key was refused: check the quorum at once (design §12.5). */
  onSignerRefused: () => Promise<void>
  /** Unix seconds. */
  now: () => number
}

/** One submitter at a time; a submission older than this is treated as lost (design §6.3). */
export const SUBMIT_LEASE_MS = 120_000
/** A request that never reached Privy fails after this (design §6.3). */
export const REQUEST_TTL_MS = 24 * 60 * 60 * 1000

export const referenceOf = (p: Pick<Participation, 'id' | 'attempt'>) => `${p.id}:${p.attempt}`

export function isRetryable(p: Pick<Participation, 'failureCode' | 'attempt'>): boolean {
  return p.failureCode !== 'policy_denied' && p.attempt < MAX_PARTICIPATION_ATTEMPTS
}

const nowDate = (deps: Pick<ExecutionDeps, 'now'>) => new Date(deps.now() * 1000)

async function load(db: Db, id: string): Promise<Participation | null> {
  const [row] = await db.select().from(participations).where(eq(participations.id, id)).limit(1)
  return row ?? null
}

/** Same status and attempt as when we read it: the guard on every transition. */
const unchanged = (p: Participation) =>
  and(eq(participations.id, p.id), eq(participations.status, p.status), eq(participations.attempt, p.attempt))

export async function markFailed(deps: Pick<ExecutionDeps, 'db' | 'now'>, p: Participation, code: FailureCode): Promise<Participation | null> {
  const now = nowDate(deps)
  return deps.db.transaction(async (tx) => {
    const [row] = await tx
      .update(participations)
      .set({ status: 'failed', failureCode: code, failedAt: now, submitStartedAt: null, lastCheckedAt: now })
      .where(unchanged(p))
      .returning()
    if (!row) return null
    // Release the reservation once: only the transition that won gets here (design §6.3).
    await tx
      .update(quests)
      .set({ rewardReservedPoints: sql`${quests.rewardReservedPoints} - ${row.rewardPoints}` })
      .where(eq(quests.id, row.questId))
    await recordAudit(tx, {
      type: 'quest.participation_failed',
      subjectId: row.subjectId,
      actor: { type: 'system' },
      target: { type: 'participation', id: row.id },
      metadata: { questId: row.questId, failureCode: code },
      at: now,
    })
    log.info('participation failed', { questId: row.questId, attempt: row.attempt, failureCode: code })
    return row
  })
}

async function markSubmitted(deps: ExecutionDeps, p: Participation, t: { id: string; userOpHash: Hex | null }): Promise<Participation | null> {
  const now = nowDate(deps)
  return deps.db.transaction(async (tx) => {
    const [row] = await tx
      .update(participations)
      .set({
        status: 'submitted',
        privyTransactionId: t.id,
        userOpHash: t.userOpHash,
        submittedAt: now,
        submitStartedAt: null,
        lastCheckedAt: null,
      })
      .where(unchanged(p))
      .returning()
    if (!row) return null
    await recordAudit(tx, {
      type: 'quest.participation_submitted',
      subjectId: row.subjectId,
      actor: { type: 'system' },
      target: { type: 'participation', id: row.id },
      metadata: { questId: row.questId, attempt: row.attempt },
      at: now,
    })
    return row
  })
}

async function touch(deps: Pick<ExecutionDeps, 'db' | 'now'>, p: Participation): Promise<Participation> {
  const [row] = await deps.db.update(participations).set({ lastCheckedAt: nowDate(deps) }).where(unchanged(p)).returning()
  return row ?? (await load(deps.db, p.id)) ?? p
}

/**
 * Confirmed on chain: one transaction moves the reward from reserved to paid, writes the ledger,
 * adds the gas cost and pauses quests over budget (design §6.5 step 6, §6.6).
 */
async function confirm(deps: ExecutionDeps, p: Participation, txHash: Hex, gasCostWei: bigint): Promise<Participation | null> {
  const now = nowDate(deps)
  return deps.db.transaction(async (tx) => {
    const [row] = await tx
      .update(participations)
      .set({ status: 'confirmed', txHash, gasCostWei: gasCostWei.toString(), confirmedAt: now, lastCheckedAt: now })
      .where(unchanged(p))
      .returning()
    if (!row) return null
    const [quest] = await tx
      .update(quests)
      .set({
        rewardReservedPoints: sql`${quests.rewardReservedPoints} - ${row.rewardPoints}`,
        rewardPaidPoints: sql`${quests.rewardPaidPoints} + ${row.rewardPoints}`,
        gasSpentWei: sql`${quests.gasSpentWei} + ${gasCostWei.toString()}::numeric`,
      })
      .where(eq(quests.id, row.questId))
      .returning()
    await recordAudit(tx, {
      type: 'quest.participation_confirmed',
      subjectId: row.subjectId,
      actor: { type: 'system' },
      target: { type: 'participation', id: row.id },
      metadata: { questId: row.questId, rewardPoints: row.rewardPoints },
      at: now,
    })
    if (row.rewardPoints > 0) {
      await tx.insert(pointsLedger).values({
        subjectId: row.subjectId,
        delta: row.rewardPoints,
        reason: 'quest_reward',
        sourceType: 'participation',
        sourceId: row.id,
        createdBy: 'system',
        createdAt: now,
      })
      await recordAudit(tx, {
        type: 'points.credited',
        subjectId: row.subjectId,
        actor: { type: 'system' },
        target: { type: 'participation', id: row.id },
        metadata: { delta: row.rewardPoints, reason: 'quest_reward', questId: row.questId },
        at: now,
      })
    }
    await settleReferral(tx, row.subjectId, now)
    await pauseOverBudget(tx, quest, now)
    log.info('participation confirmed', { questId: row.questId, attempt: row.attempt, gasCostWei: gasCostWei.toString() })
    return row
  })
}

async function pauseQuest(tx: Db, questId: string, now: Date): Promise<void> {
  const paused = await tx
    .update(quests)
    .set({ status: 'paused', pauseReason: 'gas_budget', updatedAt: now })
    .where(and(eq(quests.id, questId), eq(quests.status, 'active')))
    .returning({ id: quests.id })
  if (paused.length === 0) return
  log.warn('budget exceeded, quest paused', { questId })
  await recordAudit(tx, {
    type: 'quest.paused',
    actor: { type: 'system' },
    target: { type: 'quest', id: questId },
    metadata: { questId, reason: 'gas_budget' },
    at: now,
  })
}

/** Per-quest budget, then the global one over every on-chain quest (design §6.6). */
async function pauseOverBudget(tx: Db, quest: typeof quests.$inferSelect | undefined, now: Date): Promise<void> {
  if (!quest) return
  if (BigInt(quest.gasSpentWei) >= BigInt(quest.gasBudgetWei)) await pauseQuest(tx, quest.id, now)
  const global = await globalGasBudgetWei(tx)
  if (global === null) return
  const [sum] = await tx
    .select({ total: sql<string>`coalesce(sum(${quests.gasSpentWei}), 0)::text` })
    .from(quests)
    .where(eq(quests.kind, 'onchain'))
  if (BigInt(sum.total) < global) return
  const active = await tx
    .select({ id: quests.id })
    .from(quests)
    .where(and(eq(quests.kind, 'onchain'), eq(quests.status, 'active')))
  for (const q of active) await pauseQuest(tx, q.id, now)
}

/** Moves to the next attempt after a resubmission also failed with no answer (design §6.4 (5)). */
async function nextAttempt(deps: ExecutionDeps, p: Participation): Promise<Participation | null> {
  if (p.attempt >= MAX_PARTICIPATION_ATTEMPTS) return markFailed(deps, p, 'provider_error')
  const [row] = await deps.db
    .update(participations)
    .set({ attempt: p.attempt + 1, submitStartedAt: null })
    .where(unchanged(p))
    .returning()
  return row ?? null
}

/** Throws 503 with a Retry-After; the participation stays `requested` (design §6.7 예외). */
function unavailable(retryAfterSec: number): never {
  throw new ApiError('temporarily_unavailable', 'the wallet provider is not answering; retry later', { retryAfterSec })
}

/**
 * Sends the current attempt to Privy, at most one caller at a time (lease on submit_started_at).
 * A lease left by a caller that died or got no answer is resumed by looking the reference up first,
 * then resending with the same key: Privy runs a key at most once (design §6.3, §6.4).
 */
export async function submitAttempt(deps: ExecutionDeps, p: Participation): Promise<Participation> {
  const now = nowDate(deps)
  const [claimed] = await deps.db
    .update(participations)
    .set({ submitStartedAt: now })
    .where(
      and(
        unchanged(p),
        or(isNull(participations.submitStartedAt), lt(participations.submitStartedAt, new Date(now.getTime() - SUBMIT_LEASE_MS))),
      ),
    )
    .returning()
  if (!claimed) return (await load(deps.db, p.id)) ?? p
  const resumed = p.submitStartedAt !== null
  const key = referenceOf(claimed)

  if (resumed) {
    const found = await lookUp(deps, key)
    if (found) return (await markSubmitted(deps, claimed, found)) ?? claimed
  }

  const account = claimed.accountId
    ? (await deps.db.select().from(accounts).where(eq(accounts.id, claimed.accountId)).limit(1))[0]
    : undefined
  const [quest] = await deps.db.select().from(quests).where(eq(quests.id, claimed.questId)).limit(1)
  if (!account || !quest || !claimed.walletAddress) return (await markFailed(deps, claimed, 'provider_error')) ?? claimed

  const tx = templateFor(quest.templateId).build(deps.contracts, { wallet: claimed.walletAddress as Address })
  const outcome = await deps.executor.submit({ walletId: account.walletId, wallet: claimed.walletAddress as Address, tx, key })
  switch (outcome.kind) {
    case 'accepted':
      return (await markSubmitted(deps, claimed, { id: outcome.transactionId, userOpHash: outcome.userOpHash })) ?? claimed
    case 'duplicate_reference': {
      const found = await lookUp(deps, key)
      if (found) return (await markSubmitted(deps, claimed, found)) ?? claimed
      return unavailable(SUBMIT_LEASE_MS / 1000)
    }
    case 'policy_denied':
      return (await markFailed(deps, claimed, 'policy_denied')) ?? claimed
    case 'simulation_failed':
      return (await markFailed(deps, claimed, 'simulation_failed')) ?? claimed
    case 'rejected':
      log.error('wallet provider rejected a template transaction', { questId: claimed.questId, attempt: claimed.attempt })
      return (await markFailed(deps, claimed, 'provider_error')) ?? claimed
    case 'unauthorized':
      await deps.onSignerRefused()
      return unavailable(SUBMIT_LEASE_MS / 1000)
    case 'unavailable':
      if (resumed) {
        // Privy replays a 5xx for the same key, so the next try needs a new key (design §6.4 (5)).
        await nextAttempt(deps, claimed)
        return unavailable(10)
      }
      return unavailable(SUBMIT_LEASE_MS / 1000)
  }
}

async function lookUp(deps: ExecutionDeps, reference: string): Promise<ProviderTransaction | null> {
  try {
    return await deps.executor.findByReference(reference)
  } catch (err) {
    if (err instanceof ProviderUnavailableError) unavailable(30)
    throw err
  }
}

const FAILED_ON_PROVIDER: Partial<Record<ProviderTransaction['status'], FailureCode>> = {
  execution_reverted: 'reverted',
  failed: 'provider_error',
  replaced: 'provider_error',
  provider_error: 'provider_error',
}

/**
 * Brings one participation forward as far as it can go now (design §6.5 판정 절차). Idempotent;
 * never throws for provider outages (the row stays as it is for the next path).
 */
export async function reconcileParticipation(deps: ExecutionDeps, id: string): Promise<Participation | null> {
  const loaded = await load(deps.db, id)
  if (!loaded) return null
  let p = loaded
  const now = nowDate(deps)
  try {
    if (p.status === 'requested') {
      if (now.getTime() - p.createdAt.getTime() > REQUEST_TTL_MS) return (await markFailed(deps, p, 'expired')) ?? (await load(deps.db, id))
      const leaseOver = !p.submitStartedAt || now.getTime() - p.submitStartedAt.getTime() >= SUBMIT_LEASE_MS
      if (!leaseOver) return p
      // Found under its reference or sent again: go on to check the chain in the same pass.
      p = await submitAttempt(deps, p)
    }
    if (p.status !== 'submitted' || !p.privyTransactionId) return p

    const t = await deps.executor.getTransaction(p.privyTransactionId)
    const failure = FAILED_ON_PROVIDER[t.status]
    if (failure) return (await markFailed(deps, p, failure)) ?? (await load(deps.db, id))
    if ((t.status !== 'confirmed' && t.status !== 'finalized') || !t.hash) return touch(deps, p)

    const receipt = await deps.chain.getReceipt(t.hash)
    if (!receipt) return touch(deps, p)
    const userOpHash = (p.userOpHash as Hex | null) ?? t.userOpHash
    if (deps.executor.sponsored && !userOpHash) {
      log.error('sponsored transaction without a UserOperation hash', { questId: p.questId })
      return (await markFailed(deps, p, 'provider_error')) ?? (await load(deps.db, id))
    }
    const [quest] = await deps.db.select().from(quests).where(eq(quests.id, p.questId)).limit(1)
    const verdict = verifyReceipt(templateFor(quest.templateId), deps.contracts, receipt, {
      wallet: p.walletAddress as Address,
      userOpHash: deps.executor.sponsored ? userOpHash : null,
    })
    if (!verdict.ok) {
      log.warn('receipt does not complete the quest', { questId: p.questId, reason: verdict.reason })
      return (await markFailed(deps, p, 'reverted')) ?? (await load(deps.db, id))
    }
    return (await confirm(deps, p, t.hash, verdict.gasCostWei)) ?? (await load(deps.db, id))
  } catch (err) {
    if (err instanceof ProviderUnavailableError || (err instanceof ApiError && err.code === 'temporarily_unavailable')) {
      log.warn('reconcile deferred, provider unavailable', { questId: p.questId, error: err })
      return (await load(deps.db, id)) ?? p
    }
    throw err
  }
}

/** Open participations for the daily cron, oldest check first (design §6.5 path 4). */
export async function openParticipationIds(db: Db, limit: number): Promise<string[]> {
  const rows = await db
    .select({ id: participations.id })
    .from(participations)
    .where(inArray(participations.status, ['requested', 'submitted']))
    .orderBy(sql`${participations.lastCheckedAt} asc nulls first`)
    .limit(limit)
  return rows.map((r) => r.id)
}
