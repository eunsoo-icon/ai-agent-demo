// Drizzle schema. Source of truth: docs/design.md §9.
// P1: subjects, accounts, quests, participations, points_ledger. P2: Poppy clients, sessions, replay, rate limits.
// Append-only triggers for points_ledger live in a custom SQL migration (drizzle/0001_*.sql).

import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'

const tstz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })
const wei = (name: string) => numeric(name, { precision: 78, scale: 0 })

export const SIGNER_STATES = ['active', 'missing', 'policy_mismatch'] as const
export const QUEST_KINDS = ['signup', 'onchain', 'referral'] as const
export const QUEST_STATUSES = ['draft', 'active', 'paused', 'ended'] as const
export const PARTICIPATION_STATUSES = ['requested', 'submitted', 'confirmed', 'failed'] as const
export const FAILURE_CODES = [
  'policy_denied',
  'simulation_failed',
  'reverted',
  'provider_error',
  'expired',
  'attempts_exhausted',
] as const
export const REQUESTED_VIA = ['agent', 'web'] as const
export const LEDGER_REASONS = ['quest_reward', 'referral_reward', 'adjustment'] as const
export const LEDGER_SOURCE_TYPES = ['participation', 'referral', 'operator'] as const
export const LEDGER_CREATED_BY = ['system', 'operator'] as const
export const MAX_PARTICIPATION_ATTEMPTS = 3

// Renders `'a', 'b'` for CHECK (... IN (...)). Values are compile-time constants, never user input.
const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '))

/** Pseudonymous owner of ledger rows. Survives withdrawal (design §4.4). */
export const subjects = pgTable('subjects', {
  id: uuid('id').primaryKey().defaultRandom(),
  handle: text('handle').notNull().unique(),
  createdAt: tstz('created_at').notNull().defaultNow(),
  anonymizedAt: tstz('anonymized_at'),
})

/** Personal account. Deleted on withdrawal; no email column (design K-10). */
export const accounts = pgTable(
  'accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    subjectId: uuid('subject_id')
      .notNull()
      .unique()
      .references(() => subjects.id),
    privyUserId: text('privy_user_id').notNull().unique(),
    walletId: text('wallet_id').notNull().unique(),
    walletAddress: text('wallet_address').notNull().unique(),
    rejoined: boolean('rejoined').notNull().default(false),
    signerState: text('signer_state', { enum: SIGNER_STATES }).notNull(),
    signerCheckedAt: tstz('signer_checked_at'),
    referralCode: text('referral_code').notNull().unique(),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (t) => [check('accounts_signer_state_ck', sql`${t.signerState} IN (${inList(SIGNER_STATES)})`)],
)

export type QuestContent = {
  title: { ko: string; en: string }
  description: { ko: string; en: string }
  partner?: { name: string; mock: boolean }
  referral?: { maxRewardedPerReferrer: number }
}

export const quests = pgTable(
  'quests',
  {
    id: text('id').primaryKey(),
    kind: text('kind', { enum: QUEST_KINDS }).notNull(),
    status: text('status', { enum: QUEST_STATUSES }).notNull(),
    pauseReason: text('pause_reason'),
    startsAt: tstz('starts_at').notNull(),
    endsAt: tstz('ends_at'),
    rewardPoints: integer('reward_points').notNull(),
    rewardCapPoints: integer('reward_cap_points').notNull(),
    rewardReservedPoints: integer('reward_reserved_points').notNull().default(0),
    rewardPaidPoints: integer('reward_paid_points').notNull().default(0),
    templateId: text('template_id'),
    gasBudgetWei: wei('gas_budget_wei').notNull().default('0'),
    gasSpentWei: wei('gas_spent_wei').notNull().default('0'),
    content: jsonb('content').$type<QuestContent>().notNull(),
    updatedAt: tstz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('quests_kind_ck', sql`${t.kind} IN (${inList(QUEST_KINDS)})`),
    check('quests_status_ck', sql`${t.status} IN (${inList(QUEST_STATUSES)})`),
    check('quests_period_ck', sql`${t.endsAt} IS NULL OR ${t.endsAt} > ${t.startsAt}`),
    check('quests_reward_ck', sql`${t.rewardPoints} >= 0 AND ${t.rewardCapPoints} >= 0`),
    check(
      'quests_reward_cap_ck',
      sql`${t.rewardReservedPoints} >= 0 AND ${t.rewardPaidPoints} >= 0 AND ${t.rewardReservedPoints} + ${t.rewardPaidPoints} <= ${t.rewardCapPoints}`,
    ),
    check('quests_template_ck', sql`(${t.kind} = 'onchain') = (${t.templateId} IS NOT NULL)`),
    check('quests_gas_ck', sql`${t.gasBudgetWei} >= 0 AND ${t.gasSpentWei} >= 0`),
  ],
)

export const participations = pgTable(
  'participations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    subjectId: uuid('subject_id')
      .notNull()
      .references(() => subjects.id),
    accountId: uuid('account_id').references(() => accounts.id, { onDelete: 'set null' }),
    questId: text('quest_id')
      .notNull()
      .references(() => quests.id),
    status: text('status', { enum: PARTICIPATION_STATUSES }).notNull(),
    attempt: smallint('attempt').notNull().default(1),
    privyTransactionId: text('privy_transaction_id').unique(),
    userOpHash: text('user_op_hash'),
    txHash: text('tx_hash'),
    walletAddress: text('wallet_address'),
    gasCostWei: wei('gas_cost_wei'),
    rewardPoints: integer('reward_points').notNull(),
    failureCode: text('failure_code', { enum: FAILURE_CODES }),
    requestedVia: text('requested_via', { enum: REQUESTED_VIA }).notNull(),
    clientId: text('client_id'),
    submitStartedAt: tstz('submit_started_at'),
    lastCheckedAt: tstz('last_checked_at'),
    createdAt: tstz('created_at').notNull().defaultNow(),
    submittedAt: tstz('submitted_at'),
    confirmedAt: tstz('confirmed_at'),
    failedAt: tstz('failed_at'),
  },
  (t) => [
    unique('participations_subject_quest_uk').on(t.subjectId, t.questId),
    check('participations_status_ck', sql`${t.status} IN (${inList(PARTICIPATION_STATUSES)})`),
    check('participations_attempt_ck', sql`${t.attempt} BETWEEN 1 AND ${sql.raw(String(MAX_PARTICIPATION_ATTEMPTS))}`),
    check(
      'participations_failure_ck',
      sql`${t.failureCode} IS NULL OR ${t.failureCode} IN (${inList(FAILURE_CODES)})`,
    ),
    check('participations_via_ck', sql`${t.requestedVia} IN (${inList(REQUESTED_VIA)})`),
    check('participations_reward_ck', sql`${t.rewardPoints} >= 0`),
    index('participations_open_idx')
      .on(t.status, t.lastCheckedAt)
      .where(sql`${t.status} IN ('requested', 'submitted')`),
    index('participations_subject_idx').on(t.subjectId, t.createdAt.desc()),
  ],
)

/** Append-only points ledger (FR-RWD-01). UPDATE/DELETE/TRUNCATE are blocked by triggers. */
export const pointsLedger = pgTable(
  'points_ledger',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    subjectId: uuid('subject_id')
      .notNull()
      .references(() => subjects.id),
    delta: integer('delta').notNull(),
    reason: text('reason', { enum: LEDGER_REASONS }).notNull(),
    sourceType: text('source_type', { enum: LEDGER_SOURCE_TYPES }).notNull(),
    sourceId: text('source_id').notNull(),
    note: text('note'),
    createdBy: text('created_by', { enum: LEDGER_CREATED_BY }).notNull(),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('ledger_source_uk').on(t.sourceType, t.sourceId),
    check('ledger_delta_ck', sql`${t.delta} <> 0`),
    check('ledger_reason_ck', sql`${t.reason} IN (${inList(LEDGER_REASONS)})`),
    check('ledger_source_type_ck', sql`${t.sourceType} IN (${inList(LEDGER_SOURCE_TYPES)})`),
    check('ledger_created_by_ck', sql`${t.createdBy} IN (${inList(LEDGER_CREATED_BY)})`),
    check('ledger_adjustment_note_ck', sql`${t.reason} <> 'adjustment' OR ${t.note} IS NOT NULL`),
    index('ledger_subject_idx').on(t.subjectId, t.createdAt.desc()),
  ],
)

// ---------------------------------------------------------------- Poppy (P2, design §9.2 "Poppy 테이블")

export const REPLAY_KINDS = ['session', 'assertion'] as const

/** Agents we have seen, and the block switch (design §11.5). */
export const poppyClients = pgTable('poppy_clients', {
  clientId: text('client_id').primaryKey(),
  displayName: text('display_name'),
  logoUri: text('logo_uri'),
  blocked: boolean('blocked').notNull().default(false),
  firstSeenAt: tstz('first_seen_at').notNull().defaultNow(),
  updatedAt: tstz('updated_at').notNull().defaultNow(),
})

/**
 * Poppy Sessions (spec §5.4, §5.5). The first verified Session JWT fixes `sub` and `agent_id`;
 * later ones with other values are rejected (design §3.2 step 9).
 */
export const poppySessions = pgTable(
  'poppy_sessions',
  {
    clientId: text('client_id').notNull(),
    sid: text('sid').notNull(),
    poppyUserId: text('poppy_user_id').notNull(),
    agentId: text('agent_id'),
    accountId: uuid('account_id').references(() => accounts.id, { onDelete: 'set null' }),
    createdAt: tstz('created_at').notNull().defaultNow(),
    lastSeenAt: tstz('last_seen_at').notNull().defaultNow(),
    endedAt: tstz('ended_at'),
  },
  (t) => [primaryKey({ columns: [t.clientId, t.sid] }), index('sessions_account_idx').on(t.accountId)],
)

/** Used JWT ids, shared by every function instance (design §11.3). */
export const poppyReplay = pgTable(
  'poppy_replay',
  {
    kind: text('kind', { enum: REPLAY_KINDS }).notNull(),
    clientId: text('client_id').notNull(),
    jti: text('jti').notNull(),
    expiresAt: tstz('expires_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.kind, t.clientId, t.jti] }),
    check('replay_kind_ck', sql`${t.kind} IN (${inList(REPLAY_KINDS)})`),
    index('replay_expires_idx').on(t.expiresAt),
  ],
)

/** Fixed-window request counters (design §11.2). */
export const rateLimitCounters = pgTable(
  'rate_limit_counters',
  {
    key: text('key').notNull(),
    windowStart: tstz('window_start').notNull(),
    count: integer('count').notNull(),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] }), index('rl_window_idx').on(t.windowStart)],
)
