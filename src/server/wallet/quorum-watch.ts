import 'server-only'

import { createPrivateKey, createPublicKey } from 'node:crypto'

import { recordAudit } from '@/server/audit/audit'
import type { Db } from '@/server/db/client'
import { createLogger } from '@/server/log'
import { turnKillSwitchOn } from '@/server/settings/settings'

// Signer quorum watch (design §12.5, Q-13). A signer key can rewrite its own quorum, so a leaked
// key could lock us out of every wallet. Privy cannot prevent that; we notice it and stop execution.

const log = createLogger('security')

export interface QuorumSnapshot {
  authorization_keys: Array<{ public_key: string }>
  authorization_threshold: number | null
  user_ids: string[] | null
  key_quorum_ids?: string[]
}

export interface QuorumSource {
  /** The signer quorum as Privy has it now. Throws when Privy cannot be reached. */
  getSignerQuorum(): Promise<QuorumSnapshot>
}

/** Base64 SPKI DER, PEM armour and whitespace removed: the form Privy shows public keys in. */
export const normalizeKey = (k: string) => k.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')

export function publicKeyOf(privateKeyB64: string): string {
  const priv = createPrivateKey({ key: Buffer.from(privateKeyB64, 'base64'), format: 'der', type: 'pkcs8' })
  return createPublicKey(priv).export({ format: 'der', type: 'spki' }).toString('base64')
}

export interface QuorumExpectation {
  /** Public key of PRIVY_AUTHORIZATION_PRIVATE_KEY. */
  current: string
  /** PRIVY_SIGNER_ROTATION_PUBLIC_KEY during a planned rotation. */
  rotation?: string
}

/** Problems with the quorum, or [] when it is exactly what we expect (design §12.5 cron 감시). */
export function quorumProblems(q: QuorumSnapshot, expect: QuorumExpectation): string[] {
  const keys = q.authorization_keys.map((k) => normalizeKey(k.public_key))
  const allowed = new Set([normalizeKey(expect.current), ...(expect.rotation ? [normalizeKey(expect.rotation)] : [])])
  const problems: string[] = []
  if (!keys.includes(normalizeKey(expect.current))) problems.push('our current key is not in the quorum')
  if (keys.some((k) => !allowed.has(k))) problems.push('the quorum has a key we did not expect')
  if ((q.user_ids?.length ?? 0) > 0) problems.push('the quorum has user members')
  if ((q.key_quorum_ids?.length ?? 0) > 0) problems.push('the quorum has nested quorums')
  if (q.authorization_threshold !== 1) problems.push('the quorum threshold is not 1')
  return problems
}

export type WatchResult = 'ok' | 'mismatch' | 'unreachable'

/**
 * Reads the quorum and turns the kill switch on when it is not ours. An unreachable Privy is only a
 * warning, so a provider outage never stops the service (design §12.5).
 */
export async function watchSignerQuorum(db: Db, source: QuorumSource, expect: QuorumExpectation, now: Date): Promise<WatchResult> {
  let q: QuorumSnapshot
  try {
    q = await source.getSignerQuorum()
  } catch (err) {
    log.warn('signer quorum check skipped, provider unreachable', { error: err })
    return 'unreachable'
  }
  const problems = quorumProblems(q, expect)
  if (problems.length === 0) return 'ok'
  await db.transaction(async (tx) => {
    await turnKillSwitchOn(tx, now)
    await recordAudit(tx, {
      type: 'security.kill_switch_on',
      actor: { type: 'system' },
      target: { type: 'settings', id: 'execution_kill_switch' },
      metadata: { reason: 'signer_quorum_mismatch' },
      at: now,
    })
  })
  // Public keys only; no private key is ever read here.
  log.error('signer quorum mismatch', {
    problems,
    publicKeys: q.authorization_keys.map((k) => normalizeKey(k.public_key)),
    threshold: q.authorization_threshold,
  })
  return 'mismatch'
}
