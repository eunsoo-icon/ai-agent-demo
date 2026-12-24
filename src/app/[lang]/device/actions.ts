'use server'

import { redirect } from 'next/navigation'

import { localizedPath } from '@/i18n/locales'
import { appDeps } from '@/server/context'
import { decideDeviceRequest, normalizeUserCode, showUserCode } from '@/server/oauth/device'
import { currentWebSession, requestIp, sessionAccount, webActionError, type WebActionError } from '@/server/web/session'

// Approve and decline for a device code (design §18.7.4). Server Actions are public endpoints: each
// one reads the session itself and checks the code again. Opening the page never decides anything.

type State = { error: WebActionError } | null

function text(form: FormData, name: string): string {
  const v = form.get(name)
  return typeof v === 'string' ? v : ''
}

async function decide(form: FormData, approve: boolean): Promise<State> {
  const session = await currentWebSession()
  const account = session ? await sessionAccount(session) : null
  if (!account) return { error: 'signInFirst' }
  const userCode = normalizeUserCode(text(form, 'user_code'))
  if (!userCode) return { error: 'expired' }
  try {
    await decideDeviceRequest(appDeps(), {
      userCode,
      account,
      ip: await requestIp(),
      approval: approve
        ? {
            scopes: form.getAll('scope').filter((s): s is string => typeof s === 'string'),
            duration: text(form, 'duration'),
            confirmed: text(form, 'confirm') === 'yes',
          }
        : null,
    })
  } catch (e) {
    return { error: webActionError(e) }
  }
  return null
}

export async function approveDeviceAction(_prev: State, form: FormData): Promise<State> {
  const failed = await decide(form, true)
  if (failed) return failed
  const result = text(form, 'duration') === 'month' ? 'approved-month' : 'approved'
  redirect(`${localizedPath('/device', text(form, 'lang'))}?result=${result}`)
}

export async function declineDeviceAction(form: FormData): Promise<void> {
  const page = localizedPath('/device', text(form, 'lang'))
  const failed = await decide(form, false)
  if (!failed) redirect(`${page}?result=denied`)
  // Show the page again, which says what is wrong with the request.
  const code = normalizeUserCode(text(form, 'user_code'))
  redirect(code ? `${page}?user_code=${showUserCode(code)}` : page)
}
