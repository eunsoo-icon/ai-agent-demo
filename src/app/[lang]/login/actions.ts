'use server'

import { redirect } from 'next/navigation'

import { localizedPath } from '@/i18n/locales'
import { appDeps } from '@/server/context'
import { accountForSession } from '@/server/oauth/consent'
import { currentWebSession, referralFromCookie, requestIp, webActionError, type WebActionError } from '@/server/web/session'

// Web sign-up (UC-03 path, design §4.1): the same account creation as agent consent, via 'web'.
// A referral link cookie (design §7.2 path 3) is applied when the account is created.

export async function signUpAction(_prev: { error: WebActionError } | null, form: FormData) {
  const session = await currentWebSession()
  if (!session) return { error: 'signInFirst' as const }
  try {
    const code = await referralFromCookie()
    await accountForSession(appDeps(), session, {
      via: 'web',
      ip: await requestIp(),
      delegationAgreed: form.get('delegation') === 'agree',
      referral: code ? { code, source: 'link' } : undefined,
    })
  } catch (e) {
    return { error: webActionError(e) }
  }
  const lang = form.get('lang')
  redirect(localizedPath('/me', typeof lang === 'string' ? lang : undefined))
}
