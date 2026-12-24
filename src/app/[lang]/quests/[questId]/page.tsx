import { and, eq } from 'drizzle-orm'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'

import { explorerTxUrl, QUEST_CHAIN } from '../../../../../config/chains'

import { JoinButton } from '@/components/quests/JoinButton'
import { getDictionary } from '@/i18n/dictionary'
import { fill } from '@/i18n/labels'
import { isLocale } from '@/i18n/locales'
import { appDeps } from '@/server/context'
import type { Db } from '@/server/db/client'
import { participations } from '@/server/db/schema'
import { isRetryable, type Participation } from '@/server/quests/reconcile'
import { statusesFor } from '@/server/quests/service'
import { publicQuest } from '@/server/quests/web'
import { currentWebSession, sessionAccount } from '@/server/web/session'

import { joinQuestAction } from '../../me/actions'

// Quest detail (design §8.1): what it is, reward, chain, period, my status and the join button.

const QUEST_ID = /^[a-z0-9][a-z0-9-]{0,63}$/

export default function QuestPage({ params }: PageProps<'/[lang]/quests/[questId]'>) {
  // Quest ids are known only at request time, so the params are read inside the Suspense boundary.
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-12 font-sans">
      <Suspense fallback={<p aria-busy="true">…</p>}>
        <Quest params={params} />
      </Suspense>
    </main>
  )
}

async function Quest({ params }: { params: PageProps<'/[lang]/quests/[questId]'>['params'] }) {
  const { lang, questId } = await params
  if (!isLocale(lang) || !QUEST_ID.test(questId)) notFound()
  await connection()
  const dict = getDictionary(lang)
  const deps = appDeps()
  const q = await publicQuest(deps.db, questId, lang, new Date(deps.now() * 1000))
  if (!q) notFound()
  const session = await currentWebSession()
  const account = session ? await sessionAccount(session) : null
  const p = account ? await myParticipation(deps.db, account.id, q.id) : null
  const status = account ? ((await statusesFor(deps.db, account.id, [q.id])).get(q.id) ?? 'not_joined') : 'not_joined'
  const retry = p !== null && p.status === 'failed' && isRetryable(p)
  const canJoin = account !== null && q.kind === 'onchain' && q.reason === null && (p === null || retry)
  const date = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'Asia/Seoul' })
  return (
    <article data-quest-id={q.id} data-quest-status={account ? status : undefined} data-joinable={q.reason === null}>
      <h1 className="text-2xl font-semibold">{q.title}</h1>
      <p className="mt-3">{q.description}</p>
      <dl className="mt-6 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
        <dt className="text-zinc-500">{dict.questPage.reward}</dt>
        <dd>{fill(dict.quests.reward, String(q.rewardPoints))}</dd>
        <dt className="text-zinc-500">{dict.questPage.chain}</dt>
        <dd>{q.kind === 'onchain' ? 'Base Sepolia (testnet)' : dict.questPage.offchain}</dd>
        <dt className="text-zinc-500">{dict.questPage.period}</dt>
        <dd>
          {date.format(q.startsAt)} – {q.endsAt ? date.format(q.endsAt) : dict.questPage.noEnd}
        </dd>
        {q.partner && (
          <>
            <dt className="text-zinc-500">{dict.questPage.partner}</dt>
            <dd>
              {q.partner.name}
              {q.partner.mock ? ` (${dict.questPage.mockPartner})` : ''}
            </dd>
          </>
        )}
        <dt className="text-zinc-500">{dict.questPage.availability}</dt>
        <dd data-unavailable-reason={q.reason ?? ''}>{q.reason ? dict.quests.unavailable[q.reason] : dict.questPage.open}</dd>
        {account && (
          <>
            <dt className="text-zinc-500">{dict.questPage.myStatus}</dt>
            <dd data-status={status}>{dict.quests.status[status]}</dd>
          </>
        )}
      </dl>
      {q.kind === 'referral' && <p className="mt-4 text-sm">{dict.questPage.referralHow}</p>}
      {q.kind === 'signup' && <p className="mt-4 text-sm">{dict.questPage.signupHow}</p>}
      {p?.txHash && (
        <p className="mt-4 text-sm">
          <a href={explorerTxUrl(QUEST_CHAIN, p.txHash)} target="_blank" rel="noreferrer" className="underline" data-tx-hash={p.txHash}>
            {dict.quests.tx}
          </a>
        </p>
      )}
      {canJoin && (
        <form action={joinQuestAction} className="mt-6">
          <input type="hidden" name="lang" value={lang} />
          <input type="hidden" name="quest_id" value={q.id} />
          <JoinButton questId={q.id} label={retry ? dict.quests.retry : dict.quests.join} workingLabel={dict.quests.joining} />
        </form>
      )}
      {!account && q.kind === 'onchain' && (
        <p className="mt-6 text-sm">
          <Link href={`/${lang}/login`} className="underline">
            {dict.questPage.signInToJoin}
          </Link>
        </p>
      )}
    </article>
  )
}

async function myParticipation(db: Db, accountId: string, questId: string): Promise<Participation | null> {
  const [p] = await db
    .select()
    .from(participations)
    .where(and(eq(participations.accountId, accountId), eq(participations.questId, questId)))
    .limit(1)
  return p ?? null
}
