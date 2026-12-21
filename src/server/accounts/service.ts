import 'server-only'

import { createHmac } from 'node:crypto'

import { and, eq, inArray, sql } from 'drizzle-orm'

import { recordAudit } from '@/server/audit/audit'
import type { Identity } from '@/server/auth/identity'
import { randomCrockford } from '@/server/crypto'
import type { Db } from '@/server/db/client'
import { accounts, participations, pointsLedger, quests, subjects, withdrawnIdentities } from '@/server/db/schema'
import { ApiError } from '@/server/http/errors'
import { createLogger } from '@/server/log'
import { unavailableReason } from '@/server/quests/service'
import { attributeReferral, type ReferralSource } from '@/server/referrals/service'
import type { UserWallet } from '@/server/wallet/service'

// Account creation, the only way an account comes to exist (FR-ACC-01, FR-ACC-02, design §4.1).
// Agent sign-up (consent page) and web sign-up both call createAccount().

const log = createLogger('accounts')

export const SIGNUP_QUEST_ID = 'signup'
const HANDLE_PREFIX = 'quester-'
const HANDLE_LENGTH = 4
const REFERRAL_CODE_LENGTH = 8
const MAX_UNIQUE_ATTEMPTS = 8

export type Account = typeof accounts.$inferSelect

export async function findAccountByPrivyUser(db: Db, privyUserId: string): Promise<Account | null> {
  const [row] = await db.select().from(accounts).where(eq(accounts.privyUserId, privyUserId)).limit(1)
  return row ?? null
}

export async function findAccount(db: Db, accountId: string): Promise<Account | null> {
  const [row] = await db.select().from(accounts).where(eq(accounts.id, accountId)).limit(1)
  return row ?? null
}

/** HMAC-SHA256(key, "google:" + subject) for every key version (design §4.5). */
export function identityHmacs(keys: ReadonlyMap<number, Buffer>, googleSubject: string): Buffer[] {
  return [...keys.values()].map((k) => createHmac('sha256', k).update(`google:${googleSubject}`).digest())
}

export async function isRejoin(db: Db, keys: ReadonlyMap<number, Buffer>, googleSubject: string): Promise<boolean> {
  const hmacs = identityHmacs(keys, googleSubject)
  if (hmacs.length === 0) return false
  const rows = await db
    .select({ v: withdrawnIdentities.keyVersion })
    .from(withdrawnIdentities)
    .where(inArray(withdrawnIdentities.identityHmac, hmacs))
    .limit(1)
  return rows.length > 0
}

/**
 * Sign-up and execution need our signer on the wallet with exactly our policy (design §5.4,
 * T-02-d). Anything else is refused before any write; a policy mismatch is audited and logged.
 */
export async function assertWalletReady(
  db: Db,
  wallet: UserWallet | null,
  via: 'agent' | 'web',
  now: Date,
): Promise<UserWallet> {
  if (!wallet) throw new ApiError('wallet_not_ready', 'the wallet is not created yet')
  if (wallet.signerState === 'active') return wallet
  if (wallet.signerState === 'policy_mismatch') {
    log.warn('signer attached without our policy, refused', { via })
    await recordAudit(db, {
      type: 'wallet.signer_policy_mismatch',
      actor: { type: 'system' },
      target: { type: 'wallet', id: wallet.walletId },
      metadata: { signerState: wallet.signerState },
      at: now,
    })
  }
  throw new ApiError('wallet_not_ready', 'the wallet does not have the agent-quest signer with its policy')
}

export interface CreateAccountInput {
  identity: Identity
  wallet: UserWallet | null
  via: 'agent' | 'web'
  /** The agent whose sign-in created the account, if any. */
  clientId?: string
  /** A referral code from the consent page or the referral link cookie (design §7.2 paths 1, 3). */
  referral?: { code: string; source: ReferralSource }
}

export interface CreateAccountOptions {
  hmacKeys: ReadonlyMap<number, Buffer> | undefined
  now: Date
}

export interface CreateAccountResult {
  account: Account
  created: boolean
}

/**
 * Creates the account in one transaction: subject, account, signup quest and ledger, audit
 * (design §4.1). Refuses before writing anything unless the wallet has our signer with exactly our
 * policy (design §5.4, T-02-d). Returns the existing account when this Google user already has one.
 */
export async function createAccount(db: Db, input: CreateAccountInput, opts: CreateAccountOptions): Promise<CreateAccountResult> {
  const existing = await findAccountByPrivyUser(db, input.identity.privyUserId)
  if (existing) return { account: existing, created: false }

  const wallet = await assertWalletReady(db, input.wallet, input.via, opts.now)
  if (!opts.hmacKeys || opts.hmacKeys.size === 0) {
    // Without keys we could not tell a rejoin apart (design §4.5); refuse rather than over-reward.
    throw new Error('IDENTITY_HMAC_KEYS is not configured')
  }
  const rejoined = await isRejoin(db, opts.hmacKeys, input.identity.googleSubject)

  try {
    return await db.transaction(async (tx) => {
      const subjectId = await insertSubject(tx, opts.now)
      const account = await insertAccount(tx, {
        subjectId,
        privyUserId: input.identity.privyUserId,
        wallet,
        rejoined,
        now: opts.now,
      })
      const signupRewarded = rejoined ? false : await rewardSignup(tx, account, input, opts.now)
      if (input.referral && !rejoined) await tryReferral(tx, account, input.referral, opts.now)
      const actor = input.via === 'agent' ? { type: 'agent' as const, id: input.clientId } : { type: 'user' as const, id: account.id }
      await recordAudit(tx, {
        type: 'account.created',
        subjectId,
        actor,
        target: { type: 'account', id: account.id },
        metadata: { via: input.via, rejoined, signupRewarded },
        at: opts.now,
      })
      await recordAudit(tx, {
        type: 'wallet.signer_added',
        subjectId,
        actor: { type: 'user', id: account.id },
        target: { type: 'wallet', id: account.walletId },
        metadata: { signerState: 'active' },
        at: opts.now,
      })
      log.info('account created', { via: input.via, rejoined, signupRewarded })
      return { account, created: true }
    })
  } catch (err) {
    // Two tabs finishing sign-up at once: the loser of the unique race reads the winner's row.
    const raced = await findAccountByPrivyUser(db, input.identity.privyUserId)
    if (raced) return { account: raced, created: false }
    throw err
  }
}

/** A bad code never blocks sign-up: the account is created without a referrer. */
async function tryReferral(tx: Db, account: Account, referral: { code: string; source: ReferralSource }, now: Date): Promise<void> {
  try {
    await attributeReferral(tx, { referee: account, code: referral.code, source: referral.source, now })
  } catch (err) {
    if (!(err instanceof ApiError)) throw err
    log.info('referral code not applied at sign-up', { source: referral.source, reason: err.code })
  }
}

async function insertSubject(tx: Db, now: Date): Promise<string> {
  for (let i = 0; i < MAX_UNIQUE_ATTEMPTS; i++) {
    const rows = await tx
      .insert(subjects)
      .values({ handle: HANDLE_PREFIX + randomCrockford(HANDLE_LENGTH + Math.floor(i / 3)), createdAt: now })
      .onConflictDoNothing({ target: subjects.handle })
      .returning({ id: subjects.id })
    if (rows.length === 1) return rows[0].id
  }
  throw new Error('could not pick a free leaderboard handle')
}

async function insertAccount(
  tx: Db,
  v: { subjectId: string; privyUserId: string; wallet: UserWallet; rejoined: boolean; now: Date },
): Promise<Account> {
  for (let i = 0; i < MAX_UNIQUE_ATTEMPTS; i++) {
    const rows = await tx
      .insert(accounts)
      .values({
        subjectId: v.subjectId,
        privyUserId: v.privyUserId,
        walletId: v.wallet.walletId,
        walletAddress: v.wallet.address,
        rejoined: v.rejoined,
        signerState: 'active',
        signerCheckedAt: v.now,
        referralCode: randomCrockford(REFERRAL_CODE_LENGTH),
        createdAt: v.now,
      })
      .onConflictDoNothing({ target: accounts.referralCode })
      .returning()
    if (rows.length === 1) return rows[0]
  }
  throw new Error('could not pick a free referral code')
}

/**
 * Sign-up quest: confirmed at once when it is active and has room under its cap (design §4.1).
 * Points go to the ledger in the same transaction. Returns whether the quest was completed.
 */
async function rewardSignup(tx: Db, account: Account, input: CreateAccountInput, now: Date): Promise<boolean> {
  const [quest] = await tx.select().from(quests).where(eq(quests.id, SIGNUP_QUEST_ID)).limit(1)
  if (!quest || quest.kind !== 'signup' || unavailableReason(quest, now) !== null) return false
  const reward = quest.rewardPoints
  // Conditional update keeps the cap exact under concurrent sign-ups (design §6.6).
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
  if (paid.length === 0) return false

  const [p] = await tx
    .insert(participations)
    .values({
      subjectId: account.subjectId,
      accountId: account.id,
      questId: quest.id,
      status: 'confirmed',
      rewardPoints: reward,
      requestedVia: input.via,
      clientId: input.clientId ?? null,
      createdAt: now,
      confirmedAt: now,
    })
    .returning({ id: participations.id })
  await recordAudit(tx, {
    type: 'quest.participation_confirmed',
    subjectId: account.subjectId,
    actor: { type: 'system' },
    target: { type: 'participation', id: p.id },
    metadata: { questId: quest.id, rewardPoints: reward },
    at: now,
  })
  if (reward > 0) {
    await tx.insert(pointsLedger).values({
      subjectId: account.subjectId,
      delta: reward,
      reason: 'quest_reward',
      sourceType: 'participation',
      sourceId: p.id,
      createdBy: 'system',
      createdAt: now,
    })
    await recordAudit(tx, {
      type: 'points.credited',
      subjectId: account.subjectId,
      actor: { type: 'system' },
      target: { type: 'participation', id: p.id },
      metadata: { delta: reward, reason: 'quest_reward', questId: quest.id },
      at: now,
    })
  }
  return true
}
