import { notFound, redirect } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'

import { CopyText } from '@/components/CopyText'
import { getDictionary } from '@/i18n/dictionary'
import { isLocale, type Locale } from '@/i18n/locales'
import { appDeps } from '@/server/context'
import { listDeviceConnections, type DeviceConnection } from '@/server/oauth/device'
import { listConnectedAgents, type ConnectedAgent } from '@/server/oauth/grants'
import { devicePrompt } from '@/server/referrals/prompt'
import { currentWebSession, sessionAccount } from '@/server/web/session'

import { disconnectAgentAction, disconnectDeviceAction } from './actions'

// Connected agents (design §8.1 /me/agents, §18.7.7, FR-ACC-04).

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
  const deps = appDeps()
  const [agents, devices] = await Promise.all([
    listConnectedAgents(deps.db, account.id),
    listDeviceConnections(deps.db, account.id, new Date(deps.now() * 1000)),
  ])
  const date = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Seoul' })
  return (
    <>
      {agents.length + devices.length === 0 && (
        <p className="mt-6" data-status="empty">
          {dict.agents.empty}
        </p>
      )}
      {agents.length > 0 && <PoppyAgents lang={lang} agents={agents} date={date} />}
      {devices.length > 0 && <DeviceConnections lang={lang} connections={devices} date={date} />}
      <section className="mt-10 flex flex-col gap-2">
        <h2 className="font-semibold">{dict.agents.howTitle}</h2>
        <p className="text-sm">{dict.agents.howText}</p>
        <CopyText text={devicePrompt(lang, deps.publicOrigin)} label={dict.referral.copy} copied={dict.referral.copied} testId="device-prompt" />
      </section>
    </>
  )
}

function DeviceConnections({ lang, connections, date }: { lang: Locale; connections: DeviceConnection[]; date: Intl.DateTimeFormat }) {
  const t = getDictionary(lang).agents
  return (
    <section className="mt-10">
      <h2 className="text-xl font-semibold">{t.deviceTitle}</h2>
      <ul className="mt-4 flex flex-col gap-6">
        {connections.map((c) => (
          <li key={c.id} className="rounded border border-zinc-300 p-4" data-connection-id={c.id}>
            <h3 className="font-semibold">{c.agentName ? `"${c.agentName}"` : t.deviceUnnamed}</h3>
            <p className="mt-2 text-sm">
              {t.scopes}: {c.scopes.map((s) => (
                <code key={s} className="mr-2">
                  {s}
                </code>
              ))}
            </p>
            <p className="text-sm text-zinc-500">
              {t.connectedAt}: {date.format(c.connectedAt)} · {t.lastUsed}: {c.lastUsedAt ? date.format(c.lastUsedAt) : t.never} · {t.expiresAt}:{' '}
              {date.format(c.expiresAt)}
            </p>
            <DisconnectForm lang={lang} grantId={c.id} confirm={t.confirm} submit={t.disconnect} />
          </li>
        ))}
      </ul>
      {connections.length > 1 && <DisconnectForm lang={lang} grantId="all" confirm={t.confirmAll} submit={t.disconnectAll} />}
    </section>
  )
}

function DisconnectForm({ lang, grantId, confirm, submit }: { lang: Locale; grantId: string; confirm: string; submit: string }) {
  return (
    <form action={disconnectDeviceAction} className="mt-3 flex flex-col gap-2">
      <input type="hidden" name="grant_id" value={grantId} />
      <input type="hidden" name="lang" value={lang} />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="confirm" value="yes" required />
        {confirm}
      </label>
      <button type="submit" className="self-start rounded border border-red-700 px-3 py-1 text-red-700">
        {submit}
      </button>
    </form>
  )
}

function PoppyAgents({ lang, agents, date }: { lang: Locale; agents: ConnectedAgent[]; date: Intl.DateTimeFormat }) {
  const dict = getDictionary(lang)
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
