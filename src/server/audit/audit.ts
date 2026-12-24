import 'server-only'

import { z } from 'zod'

import type { Db } from '@/server/db/client'
import { AUDIT_EVENT_TYPES, auditEvents, REFERRAL_SOURCES, REFERRAL_VOID_REASONS, SIGNER_STATES } from '@/server/db/schema'
import { SCOPES } from '@/server/oauth/scopes'

// Audit trail (NFR-SEC-06, design §11.4). Metadata is limited per event to IDs, states, scope lists,
// failure codes and quest IDs. Never email, Privy user ID, Poppy User ID, tokens or IP (T-06-c).

export type AuditEventType = (typeof AUDIT_EVENT_TYPES)[number]

const scopes = z.array(z.enum(SCOPES))
const grantId = z.uuid()

/** Metadata schema per event. strict(): an unknown field is a bug, not something to store. */
export const AUDIT_METADATA = {
  'account.created': z.strictObject({ via: z.enum(['agent', 'web']), rejoined: z.boolean(), signupRewarded: z.boolean() }),
  'wallet.signer_added': z.strictObject({ signerState: z.enum(SIGNER_STATES) }),
  'wallet.signer_policy_mismatch': z.strictObject({ signerState: z.enum(SIGNER_STATES) }),
  'wallet.signer_removed': z.strictObject({}),
  'agent.connected': z.strictObject({ grantId, scopes }),
  'agent.token_revoked': z.strictObject({ grantId, reason: z.enum(['agent_revoked', 'refresh_reuse', 'code_reuse', 'superseded']) }),
  'agent.disconnected': z.strictObject({ grants: z.number().int().nonnegative() }),
  'quest.participation_requested': z.strictObject({ questId: z.string() }),
  'quest.participation_submitted': z.strictObject({ questId: z.string(), attempt: z.number().int() }),
  'quest.participation_confirmed': z.strictObject({ questId: z.string(), rewardPoints: z.number().int() }),
  'quest.participation_failed': z.strictObject({ questId: z.string(), failureCode: z.string() }),
  'points.credited': z.strictObject({ delta: z.number().int(), reason: z.string(), questId: z.string().optional() }),
  'points.adjusted': z.strictObject({ delta: z.number().int() }),
  'referral.attributed': z.strictObject({ referralId: z.uuid(), source: z.enum(REFERRAL_SOURCES) }),
  'referral.rewarded': z.strictObject({ referralId: z.uuid() }),
  'referral.voided': z.strictObject({ referralId: z.uuid(), reason: z.enum(REFERRAL_VOID_REASONS) }),
  'quest.updated': z.strictObject({ questId: z.string() }),
  'quest.paused': z.strictObject({ questId: z.string(), reason: z.string() }),
  'account.withdrawn': z.strictObject({}),
  'security.kill_switch_on': z.strictObject({ reason: z.enum(['signer_quorum_mismatch']) }),
} as const satisfies Record<AuditEventType, z.ZodType>

export interface AuditEvent<T extends AuditEventType = AuditEventType> {
  type: T
  subjectId?: string | null
  actor: { type: 'user' | 'agent' | 'system' | 'operator'; id?: string | null }
  target: { type: string; id?: string | null }
  metadata: z.input<(typeof AUDIT_METADATA)[T]>
  at?: Date
}

/** Appends one audit row. Call inside the transaction that made the change. */
export async function recordAudit<T extends AuditEventType>(db: Db, e: AuditEvent<T>): Promise<void> {
  const metadata = AUDIT_METADATA[e.type].parse(e.metadata) as Record<string, unknown>
  await db.insert(auditEvents).values({
    eventType: e.type,
    subjectId: e.subjectId ?? null,
    actorType: e.actor.type,
    actorId: e.actor.id ?? null,
    targetType: e.target.type,
    targetId: e.target.id ?? null,
    metadata,
    ...(e.at ? { occurredAt: e.at } : {}),
  })
}
