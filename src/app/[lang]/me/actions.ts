'use server'

import { redirect } from 'next/navigation'

import { localizedPath } from '@/i18n/locales'
import { executionDeps } from '@/server/context'
import { ApiError } from '@/server/http/errors'
import { joinQuest } from '@/server/quests/participation'
import { currentWebSession, sessionAccount } from '@/server/web/session'

// Web join button (design §10.4 joinQuest): the same service function as the agent API, with the
// signed-in web account checked inside the action itself.

const QUEST_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
const SHOWN = new Set([
  'quest_not_active',
  'quest_cap_reached',
  'gas_budget_exhausted',
  'wallet_not_ready',
  'attempts_exhausted',
  'rate_limited',
  'temporarily_unavailable',
])

export async function joinQuestAction(form: FormData): Promise<void> {
  const lang = form.get('lang')
  const langValue = typeof lang === 'string' ? lang : undefined
  const session = await currentWebSession()
  const account = session ? await sessionAccount(session) : null
  if (!account) redirect(localizedPath('/login', langValue))
  const questId = form.get('quest_id')
  if (typeof questId !== 'string' || !QUEST_ID.test(questId)) redirect(localizedPath('/me', langValue))

  let result: string
  try {
    const { participation } = await joinQuest(executionDeps(), { accountId: account.id, questId, via: 'web' })
    result = participation.status === 'confirmed' ? 'confirmed' : participation.status === 'failed' ? 'failed' : 'pending'
  } catch (err) {
    result = err instanceof ApiError && SHOWN.has(err.code) ? err.code : 'error'
  }
  redirect(`${localizedPath('/me', langValue)}?quest=${encodeURIComponent(questId)}&result=${result}#quests`)
}
