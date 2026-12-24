import 'server-only'

import { cookies, headers } from 'next/headers'

import type { AuthUiConfig } from '@/components/auth/config'
import { findAccount, findAccountByPrivyUser, type Account } from '@/server/accounts/service'
import { readWebSession, webSessionCookieName, type WebSession } from '@/server/auth/webSession'
import { getEnv } from '@/server/config/env'
import { appDeps } from '@/server/context'
import { ApiError } from '@/server/http/errors'
import { createLogger } from '@/server/log'
import { ConsentRequestGone, DelegationConsentRequired } from '@/server/oauth/consent'
import { DeviceApprovalIncomplete, DeviceRequestGone } from '@/server/oauth/device'
import { normalizeReferralCode } from '@/server/referrals/service'
import { clientIpFromHeaders } from '@/server/poppy/request'

import type { WebActionError } from './errors'

export type { WebActionError } from './errors'

// Web pages and Server Actions: the signed-in browser (design §4.2), read from the cookie on every
// call. Server Actions are public endpoints, so each one calls these itself.

const log = createLogger('web')

export async function currentWebSession(): Promise<WebSession | null> {
  const deps = appDeps()
  const token = (await cookies()).get(webSessionCookieName(deps.publicOrigin))?.value
  return readWebSession(deps.db, deps.identity.realm, token, new Date(deps.now() * 1000))
}

/** The session's account, linking it when the session was created before the account. */
export async function sessionAccount(session: WebSession): Promise<Account | null> {
  const { db } = appDeps()
  if (session.accountId) return findAccount(db, session.accountId)
  return findAccountByPrivyUser(db, session.privyUserId)
}

/** The Google email to show as "signed in as". Read from Privy each time, never stored (design §12.3). */
export async function signedInEmail(session: WebSession): Promise<string | null> {
  try {
    return (await appDeps().identity.getIdentity(session.privyUserId)).email
  } catch (e) {
    log.warn('could not read the signed-in email', { error: e instanceof Error ? e.message : String(e) })
    return null
  }
}

/** Referral link cookie set by /r/{code} (design §7.2 path 3): 30 days, read at sign-up. */
export const REFERRAL_COOKIE = 'aq_ref'
export const REFERRAL_COOKIE_MAX_AGE_SEC = 30 * 24 * 3600

export async function referralFromCookie(): Promise<string | null> {
  return normalizeReferralCode((await cookies()).get(REFERRAL_COOKIE)?.value)
}

export async function requestIp(): Promise<string> {
  return clientIpFromHeaders(await headers())
}

export function authUiConfig(): AuthUiConfig {
  const env = getEnv()
  if (env.AUTH_PROVIDER === 'fake') return { mode: 'fake' }
  if (!env.PRIVY_APP_ID) throw new Error('PRIVY_APP_ID is required')
  if (env.WALLET_PROVIDER === 'fake') return { mode: 'privy', appId: env.PRIVY_APP_ID, delegation: null }
  if (!env.PRIVY_SIGNER_ID || !env.PRIVY_POLICY_ID) throw new Error('PRIVY_SIGNER_ID and PRIVY_POLICY_ID are required')
  return {
    mode: 'privy',
    appId: env.PRIVY_APP_ID,
    delegation: { signerId: env.PRIVY_SIGNER_ID, policyId: env.PRIVY_POLICY_ID },
  }
}

/** Maps what sign-up and consent can throw to a message key on the page. */
export function webActionError(e: unknown): WebActionError {
  if (e instanceof ConsentRequestGone || e instanceof DeviceRequestGone) return 'expired'
  if (e instanceof DeviceApprovalIncomplete) return 'incomplete'
  if (e instanceof DelegationConsentRequired) return 'delegationRequired'
  if (e instanceof ApiError && e.code === 'wallet_not_ready') return 'walletNotReady'
  if (e instanceof ApiError && e.code === 'rate_limited') return 'rateLimited'
  log.error('web action failed', { error: e instanceof Error ? e.message : String(e) })
  return 'failed'
}
