import { notFound, redirect } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'

import { getDictionary } from '@/i18n/dictionary'
import { isLocale, type Locale } from '@/i18n/locales'
import { appDeps } from '@/server/context'
import { listConnectedAgents } from '@/server/oauth/grants'
import { currentWebSession, sessionAccount } from '@/server/web/session'

import { disconnectAgentAction } from './actions'

// Connected agents (design §8.1 /me/agents, FR-ACC-04).

export default async function AgentsPage({ params }: PageProps<'/[lang]/me/agents'>) {
  const { lang } = await params
  if (!isLocale(lang)) notFound()
  const dict = getDictionary(lang)
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-12 font-sans">
      <h1 className="text-2xl font-semibold">{dict.agents.title}</h1>
      <Suspense fallback={<p aria-busy="true">…</p>}>
        <Agents lang={lang} />
      </Suspense>
    </main>
  )
}

async function Agents({ lang }: { lang: Locale }) {
  await connection() // per request: reads the cookie, the clock and the database
  const dict = getDictionary(lang)
  const session = await currentWebSession()
  const account = session ? await sessionAccount(session) : null
  if (!account) redirect(`/${lang}/login`)
  const agents = await listConnectedAgents(appDeps().db, account.id)
  if (agents.length === 0) return <p className="mt-6" data-status="empty">{dict.agents.empty}</p>
  const date = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Seoul' })
  return (
    <ul className="mt-6 flex flex-col gap-6">
      {agents.map((a) => (
        <li key={a.clientId} className="rounded border border-zinc-300 p-4" data-client-id={a.clientId}>
          <h2 className="font-semibold">{a.clientName ?? a.clientDomain}</h2>
          <p className="text-sm">
            <code>{a.clientDomain}</code>
          </p>
          <p className="mt-2 text-sm">
            {dict.agents.scopes}: {a.scopes.map((s) => (
              <code key={s} className="mr-2">
                {s}
              </code>
            ))}
          </p>
          <p className="text-sm text-zinc-500">
            {dict.agents.lastUsed}: {a.lastUsedAt ? date.format(a.lastUsedAt) : dict.agents.never}
          </p>
          <form action={disconnectAgentAction} className="mt-3 flex flex-col gap-2">
            <input type="hidden" name="client_id" value={a.clientId} />
            <input type="hidden" name="lang" value={lang} />
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="confirm" value="yes" required />
              {dict.agents.confirm}
            </label>
            <button type="submit" className="self-start rounded border border-red-700 px-3 py-1 text-red-700">
              {dict.agents.disconnect}
            </button>
          </form>
        </li>
      ))}
    </ul>
  )
}
