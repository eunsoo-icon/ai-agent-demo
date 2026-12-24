'use server'

import { redirect } from 'next/navigation'

import { localizedPath } from '@/i18n/locales'
import { appDeps } from '@/server/context'
import { accountForSession } from '@/server/oauth/consent'
import { normalizeUserCode, showUserCode } from '@/server/oauth/device'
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
  const field = form.get('lang')
  const lang = typeof field === 'string' ? field : undefined
  // Sign-up from the device approval page goes back to it (design §18.7.4). Only a well-formed code is
  // taken, never an address.
  const userCode = normalizeUserCode(form.get('user_code'))
  redirect(userCode ? `${localizedPath('/device', lang)}?user_code=${showUserCode(userCode)}` : localizedPath('/me', lang))
}
