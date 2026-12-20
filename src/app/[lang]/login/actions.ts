'use server'

import { redirect } from 'next/navigation'

import { localizedPath } from '@/i18n/locales'
import { appDeps } from '@/server/context'
import { accountForSession } from '@/server/oauth/consent'
import { currentWebSession, requestIp, webActionError, type WebActionError } from '@/server/web/session'

// Web sign-up (UC-03 path, design §4.1): the same account creation as agent consent, via 'web'.

export async function signUpAction(_prev: { error: WebActionError } | null, form: FormData) {
  const session = await currentWebSession()
  if (!session) return { error: 'signInFirst' as const }
  try {
    await accountForSession(appDeps(), session, {
      via: 'web',
      ip: await requestIp(),
      delegationAgreed: form.get('delegation') === 'agree',
    })
  } catch (e) {
    return { error: webActionError(e) }
  }
  const lang = form.get('lang')
  redirect(localizedPath('/me', typeof lang === 'string' ? lang : undefined))
}
