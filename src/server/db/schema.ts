// Drizzle schema. Source of truth: docs/design.md §9.
// P1: subjects, accounts, quests, participations, points_ledger. P2: Poppy clients, sessions, replay, rate limits.
// P3: web sessions, OAuth, agent identities, audit events, withdrawn identities.
// P4: settings (kill switch, global gas budget), webhook event de-duplication.
// P5: referrals, Privy user deletion queue, hourly API usage.
// P7: device sign-in for agents without Poppy (design §18.7.6).
// Append-only triggers (points_ledger, audit_events) live in custom SQL migrations.

import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  customType,
  date,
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

// ---------------------------------------------------------------- Accounts and OAuth (P3, design §4, §9.2)

const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType: () => 'bytea',
  fromDriver: (v) => Buffer.from(v),
})

/** Browser sign-in (design §4.2). Before sign-up finishes the row has no account yet. */
export const webSessions = pgTable(
  'web_sessions',
  {
    idHash: text('id_hash').primaryKey(),
    privyUserId: text('privy_user_id').notNull(),
    accountId: uuid('account_id').references(() => accounts.id, { onDelete: 'cascade' }),
    createdAt: tstz('created_at').notNull().defaultNow(),
    lastSeenAt: tstz('last_seen_at').notNull().defaultNow(),
    expiresAt: tstz('expires_at').notNull(),
  },
  (t) => [index('web_sessions_account_idx').on(t.accountId), index('web_sessions_expires_idx').on(t.expiresAt)],
)

export const GRANT_REVOKED_REASONS = [
  'agent_revoked',
  'user_disconnected',
  'refresh_reuse',
  'code_reuse',
  'account_withdrawn',
  // The oldest of too many device connections (design §18.7.7).
  'superseded',
] as const

/** How the agent signed in: Poppy Direct Sign-In, or a code the User approved (design §18.7). */
export const GRANT_KINDS = ['poppy', 'device'] as const

/** A verified authorization request, waiting for the User on the consent page (design §3.3.2). */
export const oauthAuthorizationRequests = pgTable(
  'oauth_authorization_requests',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id').notNull(),
    redirectUri: text('redirect_uri').notNull(),
    scopes: text('scopes').array().notNull(),
    state: text('state'),
    codeChallenge: text('code_challenge').notNull(),
    referralCode: text('referral_code'),
    createdAt: tstz('created_at').notNull().defaultNow(),
    expiresAt: tstz('expires_at').notNull(),
    consumedAt: tstz('consumed_at'),
  },
  (t) => [index('authz_requests_expires_idx').on(t.expiresAt)],
)

/** One sign-in = one grant = one token family (design §4.3). */
export const oauthGrants = pgTable(
  'oauth_grants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    clientId: text('client_id').notNull(),
    kind: text('kind', { enum: GRANT_KINDS }).notNull().default('poppy'),
    /** The name a device client gave itself. Never verified. */
    agentName: text('agent_name'),
    scopes: text('scopes').array().notNull(),
    createdAt: tstz('created_at').notNull().defaultNow(),
    /** Device connections only: they end by themselves. */
    expiresAt: tstz('expires_at'),
    lastUsedAt: tstz('last_used_at'),
    revokedAt: tstz('revoked_at'),
    revokedReason: text('revoked_reason', { enum: GRANT_REVOKED_REASONS }),
  },
  (t) => [
    check('grants_kind_ck', sql`${t.kind} IN (${inList(GRANT_KINDS)}) AND (${t.kind} = 'device') = (${t.expiresAt} IS NOT NULL)`),
    check(
      'grants_revoked_ck',
      sql`(${t.revokedAt} IS NULL) = (${t.revokedReason} IS NULL) AND (${t.revokedReason} IS NULL OR ${t.revokedReason} IN (${inList(GRANT_REVOKED_REASONS)}))`,
    ),
    index('grants_account_client_idx')
      .on(t.accountId, t.clientId)
      .where(sql`${t.revokedAt} IS NULL`),
  ],
)

/** Authorization codes: 60 s, one use, stored as SHA-256 (design §3.3.2, §3.5). */
export const oauthCodes = pgTable('oauth_codes', {
  codeHash: text('code_hash').primaryKey(),
  requestId: text('request_id')
    .notNull()
    .references(() => oauthAuthorizationRequests.id, { onDelete: 'cascade' }),
  grantId: uuid('grant_id')
    .notNull()
    .references(() => oauthGrants.id, { onDelete: 'cascade' }),
  clientId: text('client_id').notNull(),
  redirectUri: text('redirect_uri').notNull(),
  codeChallenge: text('code_challenge').notNull(),
  scopes: text('scopes').array().notNull(),
  expiresAt: tstz('expires_at').notNull(),
  usedAt: tstz('used_at'),
})

/** Rotating refresh tokens (design §3.3.3). A rotated token presented again revokes the grant. */
export const oauthRefreshTokens = pgTable(
  'oauth_refresh_tokens',
  {
    tokenHash: text('token_hash').primaryKey(),
    grantId: uuid('grant_id')
      .notNull()
      .references(() => oauthGrants.id, { onDelete: 'cascade' }),
    parentHash: text('parent_hash'),
    createdAt: tstz('created_at').notNull().defaultNow(),
    expiresAt: tstz('expires_at').notNull(),
    rotatedAt: tstz('rotated_at'),
  },
  (t) => [index('refresh_grant_idx').on(t.grantId)],
)

/** Opaque access tokens, checked against their grant on every request (design K-04). */
export const oauthAccessTokens = pgTable(
  'oauth_access_tokens',
  {
    tokenHash: text('token_hash').primaryKey(),
    grantId: uuid('grant_id')
      .notNull()
      .references(() => oauthGrants.id, { onDelete: 'cascade' }),
    clientId: text('client_id').notNull(),
    scopes: text('scopes').array().notNull(),
    createdAt: tstz('created_at').notNull().defaultNow(),
    expiresAt: tstz('expires_at').notNull(),
  },
  (t) => [index('access_expires_idx').on(t.expiresAt), index('access_grant_idx').on(t.grantId)],
)

export const DEVICE_DECISIONS = ['approved', 'denied'] as const

/**
 * Device sign-in requests (RFC 8628; design §18.7.6). Both codes are stored as SHA-256 only. The
 * connection (oauth_grants) is made when the agent collects the token, not when the User approves.
 */
export const deviceAuthorizations = pgTable(
  'device_authorizations',
  {
    deviceCodeHash: text('device_code_hash').primaryKey(),
    userCodeHash: text('user_code_hash').notNull().unique(),
    agentName: text('agent_name'),
    scopes: text('scopes').array().notNull(),
    createdAt: tstz('created_at').notNull().defaultNow(),
    expiresAt: tstz('expires_at').notNull(),
    intervalSec: integer('interval_sec').notNull(),
    lastPolledAt: tstz('last_polled_at'),
    decision: text('decision', { enum: DEVICE_DECISIONS }),
    decidedAt: tstz('decided_at'),
    accountId: uuid('account_id').references(() => accounts.id, { onDelete: 'cascade' }),
    approvedScopes: text('approved_scopes').array(),
    durationSec: integer('duration_sec'),
    issuedAt: tstz('issued_at'),
  },
  (t) => [
    check(
      'device_decision_ck',
      sql`(${t.decision} IS NULL OR ${t.decision} IN (${inList(DEVICE_DECISIONS)})) AND (${t.decision} IS NULL) = (${t.decidedAt} IS NULL)`,
    ),
    // `IS TRUE`: a NULL decision must not let the check pass.
    check(
      'device_approved_ck',
      sql`((${t.decision} = 'approved') IS TRUE) = (${t.accountId} IS NOT NULL AND ${t.approvedScopes} IS NOT NULL AND ${t.durationSec} IS NOT NULL)`,
    ),
    check('device_issued_ck', sql`${t.issuedAt} IS NULL OR (${t.decision} = 'approved') IS TRUE`),
    index('device_authorizations_expires_idx').on(t.expiresAt),
    index('device_authorizations_account_idx').on(t.accountId),
  ],
)

/** Which agent User IDs belong to an account (FR-ACC-03). Deleted on withdrawal. */
export const agentIdentities = pgTable(
  'agent_identities',
  {
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    clientId: text('client_id').notNull(),
    poppyUserId: text('poppy_user_id').notNull(),
    agentId: text('agent_id'),
    firstSeenAt: tstz('first_seen_at').notNull().defaultNow(),
    lastSeenAt: tstz('last_seen_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.clientId, t.poppyUserId] })],
)

export const AUDIT_EVENT_TYPES = [
  'account.created',
  'wallet.signer_added',
  'wallet.signer_policy_mismatch',
  'wallet.signer_removed',
  'agent.connected',
  'agent.token_revoked',
  'agent.disconnected',
  'quest.participation_requested',
  'quest.participation_submitted',
  'quest.participation_confirmed',
  'quest.participation_failed',
  'points.credited',
  'points.adjusted',
  'referral.attributed',
  'referral.rewarded',
  'referral.voided',
  'quest.updated',
  'quest.paused',
  'account.withdrawn',
  'security.kill_switch_on',
] as const
export const AUDIT_ACTOR_TYPES = ['user', 'agent', 'system', 'operator'] as const

/** Append-only audit trail (NFR-SEC-06, design §11.4). No personal data in any column. */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    occurredAt: tstz('occurred_at').notNull().defaultNow(),
    eventType: text('event_type', { enum: AUDIT_EVENT_TYPES }).notNull(),
    subjectId: uuid('subject_id').references(() => subjects.id),
    actorType: text('actor_type', { enum: AUDIT_ACTOR_TYPES }).notNull(),
    actorId: text('actor_id'),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [
    check('audit_event_type_ck', sql`${t.eventType} IN (${inList(AUDIT_EVENT_TYPES)})`),
    check('audit_actor_type_ck', sql`${t.actorType} IN (${inList(AUDIT_ACTOR_TYPES)})`),
    index('audit_subject_idx').on(t.subjectId, t.occurredAt),
  ],
)

/**
 * Google identities that withdrew, as keyed HMACs only (design §4.5). Deliberately no column that
 * points at a subject, account or ledger row, and only the date of withdrawal.
 */
export const withdrawnIdentities = pgTable('withdrawn_identities', {
  identityHmac: bytea('identity_hmac').primaryKey(),
  keyVersion: smallint('key_version').notNull(),
  withdrawnOn: date('withdrawn_on', { mode: 'string' }).notNull(),
})

// ---------------------------------------------------------------- Quest execution (P4, design §6, §9.2)

export const SETTING_KEYS = ['execution_kill_switch', 'global_gas_budget_wei', 'device_sign_in_disabled'] as const

/** Operator switches (design §9.2 `settings`, §12.2 kill switch, §6.6 global gas budget). */
export const settings = pgTable(
  'settings',
  {
    key: text('key', { enum: SETTING_KEYS }).primaryKey(),
    value: jsonb('value').notNull(),
    updatedAt: tstz('updated_at').notNull().defaultNow(),
  },
  (t) => [check('settings_key_ck', sql`${t.key} IN (${inList(SETTING_KEYS)})`)],
)

/** Privy webhook de-duplication by svix message id (design §6.5 path 2, T-05-e). Kept 7 days. */
export const webhookEvents = pgTable(
  'webhook_events',
  {
    eventId: text('event_id').primaryKey(),
    receivedAt: tstz('received_at').notNull().defaultNow(),
  },
  (t) => [index('webhook_events_received_idx').on(t.receivedAt)],
)

// ---------------------------------------------------------------- Referrals, withdrawal, operations (P5)

export const REFERRAL_STATUSES = ['attributed', 'rewarded', 'void'] as const
export const REFERRAL_VOID_REASONS = ['referrer_withdrawn', 'referral_quest_unavailable', 'referrer_limit_reached'] as const
export const REFERRAL_SOURCES = ['consent', 'api', 'link'] as const

/** One attribution per referee, never changed (FR-REF-02, design §7.2). */
export const referrals = pgTable(
  'referrals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    referrerSubjectId: uuid('referrer_subject_id')
      .notNull()
      .references(() => subjects.id),
    refereeSubjectId: uuid('referee_subject_id')
      .notNull()
      .unique()
      .references(() => subjects.id),
    status: text('status', { enum: REFERRAL_STATUSES }).notNull().default('attributed'),
    voidReason: text('void_reason', { enum: REFERRAL_VOID_REASONS }),
    source: text('source', { enum: REFERRAL_SOURCES }).notNull(),
    attributedAt: tstz('attributed_at').notNull().defaultNow(),
    rewardedAt: tstz('rewarded_at'),
  },
  (t) => [
    check('referrals_not_self_ck', sql`${t.referrerSubjectId} <> ${t.refereeSubjectId}`),
    check('referrals_status_ck', sql`${t.status} IN (${inList(REFERRAL_STATUSES)})`),
    check('referrals_void_ck', sql`(${t.status} = 'void') = (${t.voidReason} IS NOT NULL)`),
    check('referrals_void_reason_ck', sql`${t.voidReason} IS NULL OR ${t.voidReason} IN (${inList(REFERRAL_VOID_REASONS)})`),
    check('referrals_source_ck', sql`${t.source} IN (${inList(REFERRAL_SOURCES)})`),
    index('referrals_referrer_idx').on(t.referrerSubjectId, t.status),
  ],
)

/**
 * Privy users to delete after withdrawal (design §4.4). Retried by the cron with backoff; the row
 * holds only the Privy user id, never a subject or account id.
 */
export const privyCleanupQueue = pgTable(
  'privy_cleanup_queue',
  {
    privyUserId: text('privy_user_id').primaryKey(),
    attempts: smallint('attempts').notNull().default(0),
    nextAttemptAt: tstz('next_attempt_at').notNull().defaultNow(),
    lastError: text('last_error'),
  },
  (t) => [index('privy_cleanup_next_idx').on(t.nextAttemptAt)],
)

/**
 * Requests per hour, agent and pseudonymous subject (FR-OPS-02, design §12.3). `subject_key` is
 * the subject id for signed-in calls and '-' otherwise; `client_id` is '-' when unverified.
 */
export const apiUsageHourly = pgTable(
  'api_usage_hourly',
  {
    bucket: tstz('bucket').notNull(),
    clientId: text('client_id').notNull(),
    subjectKey: text('subject_key').notNull(),
    route: text('route').notNull(),
    ok: integer('ok').notNull().default(0),
    clientError: integer('client_error').notNull().default(0),
    serverError: integer('server_error').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.bucket, t.clientId, t.subjectKey, t.route] }), index('api_usage_bucket_idx').on(t.bucket)],
)
