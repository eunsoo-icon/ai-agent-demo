'use server'

import { redirect } from 'next/navigation'

import { localizedPath } from '@/i18n/locales'
import { appDeps } from '@/server/context'
import { disconnectDevice } from '@/server/oauth/device'
import { disconnectAgent } from '@/server/oauth/grants'
import { currentWebSession, sessionAccount } from '@/server/web/session'

// Disconnect (UC-06, FR-ACC-04). The confirm checkbox is the explicit step of design §8.5 rule 5.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export async function disconnectAgentAction(form: FormData): Promise<void> {
  const lang = form.get('lang')
  const back = localizedPath('/me/agents', typeof lang === 'string' ? lang : undefined)
  const session = await currentWebSession()
  const account = session ? await sessionAccount(session) : null
  if (!account) redirect(localizedPath('/login', typeof lang === 'string' ? lang : undefined))
  const clientId = form.get('client_id')
  if (typeof clientId !== 'string' || form.get('confirm') !== 'yes') redirect(back)
  const deps = appDeps()
  await disconnectAgent(deps.db, account, clientId, new Date(deps.now() * 1000))
  redirect(back)
}

/** Ends one device connection, or all of them with `grant_id=all` (design §18.7.7). Only the account's own. */
export async function disconnectDeviceAction(form: FormData): Promise<void> {
  const field = form.get('lang')
  const lang = typeof field === 'string' ? field : undefined
  const back = localizedPath('/me/agents', lang)
  const session = await currentWebSession()
  const account = session ? await sessionAccount(session) : null
  if (!account) redirect(localizedPath('/login', lang))
  const grantId = form.get('grant_id')
  if (typeof grantId !== 'string' || form.get('confirm') !== 'yes' || !(grantId === 'all' || UUID.test(grantId))) redirect(back)
  const deps = appDeps()
  await disconnectDevice(deps.db, account, grantId === 'all' ? 'all' : { grantId }, new Date(deps.now() * 1000))
  redirect(back)
}
