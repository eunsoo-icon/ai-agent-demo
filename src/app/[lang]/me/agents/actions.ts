'use server'

import { redirect } from 'next/navigation'

import { localizedPath } from '@/i18n/locales'
import { appDeps } from '@/server/context'
import { disconnectAgent } from '@/server/oauth/grants'
import { currentWebSession, sessionAccount } from '@/server/web/session'

// Disconnect (UC-06, FR-ACC-04). The confirm checkbox is the explicit step of design §8.5 rule 5.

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
