'use server'

import { redirect } from 'next/navigation'

import { localizedPath } from '@/i18n/locales'
import { appDeps } from '@/server/context'
import { approveConsent, ConsentRequestGone, declineConsent } from '@/server/oauth/consent'
import { currentWebSession, requestIp, webActionError, type WebActionError } from '@/server/web/session'

// Consent buttons (design §3.3.2 steps 5-6, §8.4). Server Actions are public endpoints: each one
// reads the session itself, and the request id is only a pointer to what /oauth/authorize checked.

export type ConsentActionState = { error: WebActionError } | null

function text(form: FormData, name: string): string {
  const v = form.get(name)
  return typeof v === 'string' ? v : ''
}

export async function approveConsentAction(_prev: ConsentActionState, form: FormData): Promise<ConsentActionState> {
  const session = await currentWebSession()
  if (!session) return { error: 'signInFirst' }
  let url: string
  try {
    url = await approveConsent(appDeps(), {
      requestId: text(form, 'request'),
      session,
      approvedScopes: form.getAll('scope').filter((s): s is string => typeof s === 'string'),
      ip: await requestIp(),
      delegationAgreed: text(form, 'delegation') === 'agree',
      referralCode: text(form, 'referral_code'),
    })
  } catch (e) {
    return { error: webActionError(e) }
  }
  redirect(url)
}

export async function declineConsentAction(form: FormData): Promise<void> {
  const requestId = text(form, 'request')
  let url: string
  try {
    url = await declineConsent(appDeps(), requestId)
  } catch (e) {
    if (!(e instanceof ConsentRequestGone)) throw e
    // Already answered or expired: show the page again, which says so.
    url = `${localizedPath('/oauth/consent', text(form, 'lang'))}?request=${encodeURIComponent(requestId)}`
  }
  redirect(url)
}
