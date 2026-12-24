import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'

import { explorerAddressUrl, explorerTxUrl, QUEST_CHAIN } from '../../../../config/chains'

import { AuthProvider } from '@/components/auth/AuthProvider'
import { SignOut } from '@/components/auth/SignIn'
import { AutoRefresh } from '@/components/AutoRefresh'
import { CopyText } from '@/components/CopyText'
import { JoinButton } from '@/components/quests/JoinButton'
import { WalletBalances } from '@/components/wallet/WalletBalances'
import { getDictionary, type Dictionary } from '@/i18n/dictionary'
import { fill } from '@/i18n/labels'
import { isLocale, type Locale } from '@/i18n/locales'
import { pointsBalance } from '@/server/api/me'
import { appDeps } from '@/server/context'
import { pointsHistory } from '@/server/points/service'
import { referralPrompt, referralUrl } from '@/server/referrals/prompt'
import { isReferred, referralCounts } from '@/server/referrals/service'
import { isRetryable } from '@/server/quests/reconcile'
import { webQuests, type WebQuest } from '@/server/quests/service'
import { authUiConfig, currentWebSession, sessionAccount, signedInEmail } from '@/server/web/session'

import { joinQuestAction } from './actions'

// My account (design §8.1, §8.2): wallet, points, quests with a join button, referral code and
// prompt, point history. Quest rows carry data-* state for browser-driving agents (design §8.5);
// the page refreshes itself every 5 s while a quest is pending (rule 4).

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
  const [email, points, quests, query, history, referred, counts] = await Promise.all([
    signedInEmail(session),
    pointsBalance(deps.db, account.subjectId),
    webQuests(deps.db, new Date(deps.now() * 1000), account.id),
    searchParams,
    pointsHistory(deps.db, account.subjectId, null),
    isReferred(deps.db, account.subjectId),
    referralCounts(deps.db, account.subjectId),
  ])
  const pending = quests.some((q) => q.participation?.status === 'requested' || q.participation?.status === 'submitted')
  const questTitle = new Map(quests.map((q) => [q.quest.id, q.quest.content.title[lang]]))
  const date = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Seoul' })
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
            href={explorerAddressUrl(QUEST_CHAIN, account.walletAddress)}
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
      <section id="balances" className="mt-10">
        <h2 className="text-xl font-semibold">{dict.me.balances}</h2>
        {/* Its own boundary: a slow provider must not hold back the points and quests. */}
        <Suspense fallback={<p className="mt-3 text-sm" aria-busy="true">…</p>}>
          <WalletBalances account={account} lang={lang} dict={dict} />
        </Suspense>
      </section>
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
      {pending && <AutoRefresh />}
      <section id="referral" className="mt-10 flex flex-col gap-3">
        <h2 className="text-xl font-semibold">{dict.referral.title}</h2>
        <p className="text-sm">{dict.referral.lead}</p>
        <p className="text-sm">
          {dict.referral.code}: <strong className="font-mono" data-referral-code={account.referralCode}>{account.referralCode}</strong>
        </p>
        <p className="text-sm">{dict.referral.prompt}</p>
        <CopyText text={referralPrompt(lang, deps.publicOrigin, account.referralCode)} label={dict.referral.copy} copied={dict.referral.copied} testId="referral-prompt" />
        <p className="text-sm">{dict.referral.link}</p>
        <CopyText text={referralUrl(deps.publicOrigin, account.referralCode)} label={dict.referral.copy} copied={dict.referral.copied} testId="referral-url" />
        <p className="text-sm text-zinc-500" data-referrals={counts.attributed} data-referrals-rewarded={counts.rewarded}>
          {fill(fill(dict.referral.counts, String(counts.attributed)), String(counts.rewarded), '{rewarded}')}
        </p>
        {referred && <p className="text-sm text-zinc-500" data-referred="true">{dict.referral.referred}</p>}
      </section>
      <section id="history" className="mt-10">
        <h2 className="text-xl font-semibold">{dict.history.title}</h2>
        {history.entries.length === 0 ? (
          <p className="mt-3 text-sm" data-status="empty">{dict.history.empty}</p>
        ) : (
          <table className="mt-3 w-full text-sm">
            <thead>
              <tr className="text-left text-zinc-500">
                <th className="py-1 font-normal">{dict.history.when}</th>
                <th className="py-1 font-normal">{dict.history.what}</th>
                <th className="py-1 text-right font-normal">{dict.history.delta}</th>
              </tr>
            </thead>
            <tbody>
              {history.entries.map((e) => (
                <tr key={e.id} data-ledger-reason={e.reason} data-quest-id={e.quest_id ?? ''}>
                  <td className="py-1">{date.format(new Date(e.created_at))}</td>
                  <td className="py-1">
                    {dict.history.reasons[e.reason]}
                    {e.quest_id && e.reason === 'quest_reward' ? ` · ${questTitle.get(e.quest_id) ?? e.quest_id}` : ''}
                  </td>
                  <td className="py-1 text-right font-mono">{e.delta > 0 ? `+${e.delta}` : e.delta}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <nav className="mt-10 flex flex-wrap gap-4 text-sm">
        <Link href={`/${lang}/me/agents`} className="underline">
          {dict.me.agents}
        </Link>
        <Link href={`/${lang}/leaderboard`} className="underline">
          {dict.nav.leaderboard}
        </Link>
        <Link href={`/${lang}/me/settings`} className="underline">
          {dict.me.settings}
        </Link>
      </nav>
    </AuthProvider>
  )
}

function QuestItem({ item, lang, dict }: { item: WebQuest; lang: Locale; dict: Dictionary }) {
  const { quest, reason, status, participation: p } = item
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
        <a href={explorerTxUrl(QUEST_CHAIN, p.txHash)} target="_blank" rel="noreferrer" className="text-sm underline" data-tx-hash={p.txHash}>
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
