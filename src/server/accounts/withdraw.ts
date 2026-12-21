import 'server-only'

import { createHmac } from 'node:crypto'

import { and, eq, isNull, lte } from 'drizzle-orm'

import { getDictionary } from '@/i18n/dictionary'
import type { Locale } from '@/i18n/locales'
import { findAccount } from '@/server/accounts/service'
import { recordAudit } from '@/server/audit/audit'
import type { IdentityProvider } from '@/server/auth/identity'
import type { Db } from '@/server/db/client'
import { accounts, participations, poppySessions, privyCleanupQueue, subjects, withdrawnIdentities } from '@/server/db/schema'
import { ApiError } from '@/server/http/errors'
import { createLogger } from '@/server/log'
import type { WalletService } from '@/server/wallet/service'

// Withdrawal (FR-ACC-05, UC-07, design §4.4, §4.5). Order: the User removes our signer in the
// browser → we check it is gone → one transaction anonymizes → the Privy user is deleted after,
// with a retry queue. The ledger is never touched; the subject stays, without personal data.

const log = createLogger('accounts')

export interface WithdrawDeps {
  db: Db
  identity: IdentityProvider
  wallets: WalletService
  hmacKeys: ReadonlyMap<number, Buffer> | undefined
  now: () => number
}

/** The typed confirmation (design §8.5 rule 5): the page language's word, surrounding spaces aside. */
export function confirmsWithdrawal(lang: Locale, typed: unknown): boolean {
  return typeof typed === 'string' && typed.trim() === getDictionary(lang).settings.confirmWord
}

/** Our signer is still on the wallet: the browser step did not finish (design §4.4). */
export class SignerStillAttached extends Error {}

/** The newest key version writes; older versions are kept for lookups only (design §4.5). */
function newestKey(keys: ReadonlyMap<number, Buffer>): { version: number; key: Buffer } {
  const version = Math.max(...keys.keys())
  return { version, key: keys.get(version)! }
}

/**
 * Deletes the account and anonymizes what stays. Refuses while our signer is attached, so the
 * account data is never gone while the server could still sign for the wallet.
 */
export async function withdrawAccount(deps: WithdrawDeps, accountId: string): Promise<{ privyUserId: string }> {
  const account = await findAccount(deps.db, accountId)
  if (!account) throw new ApiError('invalid_token', 'the account no longer exists')
  if (!deps.hmacKeys || deps.hmacKeys.size === 0) throw new Error('IDENTITY_HMAC_KEYS is not configured')

  const wallet = await deps.wallets.findUserWallet(account.privyUserId)
  if (wallet && wallet.walletId === account.walletId && wallet.signerState !== 'missing') {
    throw new SignerStillAttached('the agent-quest signer is still on the wallet')
  }
  const identity = await deps.identity.getIdentity(account.privyUserId)
  const { version, key } = newestKey(deps.hmacKeys)
  const identityHmac = createHmac('sha256', key).update(`google:${identity.googleSubject}`).digest()
  const now = new Date(deps.now() * 1000)

  await deps.db.transaction(async (tx) => {
    // Grants, tokens, codes, web sessions and agent identities go with the account (FK cascade).
    await tx
      .update(poppySessions)
      .set({ endedAt: now })
      .where(and(eq(poppySessions.accountId, account.id), isNull(poppySessions.endedAt)))
    await tx.update(participations).set({ walletAddress: null, txHash: null }).where(eq(participations.accountId, account.id))
    await tx.update(subjects).set({ anonymizedAt: now }).where(eq(subjects.id, account.subjectId))
    await tx
      .insert(withdrawnIdentities)
      .values({ identityHmac, keyVersion: version, withdrawnOn: now.toISOString().slice(0, 10) })
      .onConflictDoNothing()
    await tx.insert(privyCleanupQueue).values({ privyUserId: account.privyUserId, nextAttemptAt: now }).onConflictDoNothing()
    await recordAudit(tx, {
      type: 'wallet.signer_removed',
      subjectId: account.subjectId,
      actor: { type: 'user', id: account.id },
      target: { type: 'wallet', id: account.walletId },
      metadata: {},
      at: now,
    })
    await recordAudit(tx, {
      type: 'account.withdrawn',
      subjectId: account.subjectId,
      actor: { type: 'user', id: account.id },
      target: { type: 'subject', id: account.subjectId },
      metadata: {},
      at: now,
    })
    await tx.delete(accounts).where(eq(accounts.id, account.id))
  })
  log.info('account withdrawn')
  return { privyUserId: account.privyUserId }
}

const RETRY_BASE_SEC = 60
const MAX_RETRY_SEC = 24 * 3600

/**
 * Deletes queued Privy users whose time has come (after withdrawal, then from the cron). A failure
 * backs off exponentially up to a day; the row stays until deletion succeeds.
 */
export async function drainPrivyCleanup(
  deps: Pick<WithdrawDeps, 'db' | 'identity' | 'now'>,
  limit = 20,
  only?: string,
): Promise<{ deleted: number; failed: number }> {
  const now = new Date(deps.now() * 1000)
  const due = await deps.db
    .select()
    .from(privyCleanupQueue)
    .where(and(lte(privyCleanupQueue.nextAttemptAt, now), only ? eq(privyCleanupQueue.privyUserId, only) : undefined))
    .limit(limit)
  let deleted = 0
  let failed = 0
  for (const row of due) {
    try {
      await deps.identity.deleteUser(row.privyUserId)
      await deps.db.delete(privyCleanupQueue).where(eq(privyCleanupQueue.privyUserId, row.privyUserId))
      deleted++
    } catch (err) {
      failed++
      const attempts = row.attempts + 1
      const waitSec = Math.min(RETRY_BASE_SEC * 2 ** (attempts - 1), MAX_RETRY_SEC)
      const reason = err instanceof Error ? err.message.slice(0, 200) : 'unknown'
      await deps.db
        .update(privyCleanupQueue)
        .set({ attempts, nextAttemptAt: new Date(now.getTime() + waitSec * 1000), lastError: reason })
        .where(eq(privyCleanupQueue.privyUserId, row.privyUserId))
      log.warn('privy user deletion failed, will retry', { attempts, waitSec })
    }
  }
  return { deleted, failed }
}
