import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'

import { AuthProvider } from '@/components/auth/AuthProvider'
import { SignOut } from '@/components/auth/SignIn'
import { JoinButton } from '@/components/quests/JoinButton'
import { getDictionary, type Dictionary } from '@/i18n/dictionary'
import { fill } from '@/i18n/labels'
import { isLocale, type Locale } from '@/i18n/locales'
import { pointsBalance } from '@/server/api/me'
import { appDeps } from '@/server/context'
import { isRetryable } from '@/server/quests/reconcile'
import { webQuests, type WebQuest } from '@/server/quests/service'
import { authUiConfig, currentWebSession, sessionAccount, signedInEmail } from '@/server/web/session'

import { joinQuestAction } from './actions'

// My account (design §8.1, §8.2): wallet, points and quests with a join button (P4). Referral and
// history come with P5. Quest rows carry data-* state for browser-driving agents (design §8.5).

export default async function MePage({ params, searchParams }: PageProps<'/[lang]/me'>) {
  const { lang } = await params
  if (!isLocale(lang)) notFound()
  const dict = getDictionary(lang)
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-12 font-sans">
      <h1 className="text-2xl font-semibold">{dict.me.title}</h1>
      <Suspense fallback={<p aria-busy="true">…</p>}>
        <Me lang={lang} searchParams={searchParams} />
      </Suspense>
    </main>
  )
}

async function Me({ lang, searchParams }: { lang: Locale; searchParams: PageProps<'/[lang]/me'>['searchParams'] }) {
  await connection() // per request: reads the cookie, the clock and the database
  const dict = getDictionary(lang)
  const session = await currentWebSession()
  const account = session ? await sessionAccount(session) : null
  if (!session || !account) redirect(`/${lang}/login`)
  const deps = appDeps()
  const [email, points, quests, query] = await Promise.all([
    signedInEmail(session),
    pointsBalance(deps.db, account.subjectId),
    webQuests(deps.db, new Date(deps.now() * 1000), account.id),
    searchParams,
  ])
  const result = typeof query.result === 'string' && query.result in dict.quests.result ? (query.result as keyof Dictionary['quests']['result']) : null
  return (
    <AuthProvider config={authUiConfig()}>
      <p className="mt-4 flex flex-wrap items-center gap-3 text-sm">
        {email && (
          <span>
            {dict.auth.signedInAs}: <strong data-signed-in-as>{email}</strong>
          </span>
        )}
        <SignOut label={dict.auth.signOut} />
      </p>
      <dl className="mt-6 grid grid-cols-[auto_1fr] gap-x-6 gap-y-3">
        <dt className="text-zinc-500">{dict.me.wallet}</dt>
        <dd>
          <a
            href={`https://sepolia.basescan.org/address/${account.walletAddress}`}
            target="_blank"
            rel="noreferrer"
            className="font-mono text-sm underline"
            data-wallet-address={account.walletAddress}
          >
            {account.walletAddress}
          </a>
        </dd>
        <dt className="text-zinc-500">{dict.me.points}</dt>
        <dd data-points={points}>{points}</dd>
      </dl>
      <p className="mt-2 text-sm text-zinc-500">{dict.me.pointsNote}</p>
      <section id="quests" className="mt-10">
        <h2 className="text-xl font-semibold">{dict.quests.title}</h2>
        {result && (
          <p role="status" className="mt-3 text-sm" data-join-result={result}>
            {dict.quests.result[result]}
          </p>
        )}
        <ul className="mt-4 flex flex-col gap-4">
          {quests.map((q) => (
            <QuestItem key={q.quest.id} item={q} lang={lang} dict={dict} />
          ))}
        </ul>
      </section>
      <p className="mt-6">
        <Link href={`/${lang}/me/agents`} className="underline">
          {dict.me.agents}
        </Link>
      </p>
    </AuthProvider>
  )
}

function QuestItem({ item, lang, dict }: { item: WebQuest; lang: Locale; dict: Dictionary }) {
  const { quest, reason, participation: p } = item
  const status = p?.status ?? 'not_joined'
  const retry = status === 'failed' && p !== null && isRetryable(p)
  const canJoin = quest.kind === 'onchain' && reason === null && (status === 'not_joined' || retry)
  return (
    <li className="rounded border border-zinc-300 p-4" data-quest-id={quest.id} data-quest-status={status} data-joinable={canJoin}>
      <p>
        <strong>{quest.content.title[lang]}</strong>{' '}
        <span className="text-sm text-zinc-500">· {fill(dict.quests.reward, String(quest.rewardPoints))}</span>
      </p>
      <p className="mt-1 text-sm">{quest.content.description[lang]}</p>
      <p className="mt-1 text-sm text-zinc-500">
        {dict.quests.status[status]}
        {reason && status !== 'confirmed' ? ` · ${dict.quests.unavailable[reason]}` : ''}
      </p>
      {p?.txHash && (
        <a href={`https://sepolia.basescan.org/tx/${p.txHash}`} target="_blank" rel="noreferrer" className="text-sm underline" data-tx-hash={p.txHash}>
          {dict.quests.tx}
        </a>
      )}
      {canJoin && (
        <form action={joinQuestAction}>
          <input type="hidden" name="lang" value={lang} />
          <input type="hidden" name="quest_id" value={quest.id} />
          <JoinButton questId={quest.id} label={retry ? dict.quests.retry : dict.quests.join} workingLabel={dict.quests.joining} />
        </form>
      )}
    </li>
  )
}
