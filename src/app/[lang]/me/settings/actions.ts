'use server'

import { after } from 'next/server'

import { isLocale } from '@/i18n/locales'
import { confirmsWithdrawal, drainPrivyCleanup, SignerStillAttached, withdrawAccount } from '@/server/accounts/withdraw'
import { appDeps } from '@/server/context'
import { createLogger } from '@/server/log'
import { currentWebSession, sessionAccount } from '@/server/web/session'

// Withdrawal (UC-07, design §4.4). The browser has already removed our signer; this action checks
// the account, the typed confirmation and the signer, then deletes. The Privy user is deleted after
// the response, and the cron retries if that fails.

const log = createLogger('accounts')

export type WithdrawState = { error: 'signInFirst' | 'confirmMismatch' | 'signerStillAttached' | 'failed' } | { done: true } | null

export async function withdrawAction(_prev: WithdrawState, form: FormData): Promise<WithdrawState> {
  const lang = form.get('lang')
  if (typeof lang !== 'string' || !isLocale(lang)) return { error: 'failed' }
  const session = await currentWebSession()
  const account = session ? await sessionAccount(session) : null
  if (!account) return { error: 'signInFirst' }
  if (!confirmsWithdrawal(lang, form.get('confirm'))) return { error: 'confirmMismatch' }

  const deps = appDeps()
  try {
    const { privyUserId } = await withdrawAccount(deps, account.id)
    after(async () => {
      await drainPrivyCleanup(deps, 1, privyUserId).catch((e) => log.warn('privy cleanup after withdrawal failed', { error: e }))
    })
  } catch (e) {
    if (e instanceof SignerStillAttached) return { error: 'signerStillAttached' }
    log.error('withdrawal failed', { error: e instanceof Error ? e.message : String(e) })
    return { error: 'failed' }
  }
  return { done: true }
}
