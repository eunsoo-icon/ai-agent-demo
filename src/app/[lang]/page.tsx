import Link from 'next/link'
import { notFound } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'

import { CopyText } from '@/components/CopyText'
import { QuestCard } from '@/components/quests/QuestCard'
import { getDictionary } from '@/i18n/dictionary'
import { fill } from '@/i18n/labels'
import { isLocale, type Locale } from '@/i18n/locales'
import { appDeps } from '@/server/context'
import { publicQuests } from '@/server/quests/web'
import { startPrompt } from '@/server/referrals/prompt'
import { normalizeReferralCode } from '@/server/referrals/service'

// Home (design §8.1): what this is, the line to give an agent, the quests. Testnet and points
// notices (C-05, FR-RWD-04).

export default async function Home({ params, searchParams }: PageProps<'/[lang]'>) {
  const { lang } = await params
  if (!isLocale(lang)) notFound()
  const dict = getDictionary(lang)
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-12 font-sans">
      <h1 className="text-3xl font-semibold">{dict.home.title}</h1>
      <Suspense fallback={null}>
        <Notices lang={lang} searchParams={searchParams} />
      </Suspense>
      <p className="mt-4">{dict.home.lead}</p>
      <section className="mt-6 flex flex-col gap-2">
        <h2 className="font-semibold">{dict.home.promptTitle}</h2>
        <Suspense fallback={null}>
          <StartPrompt lang={lang} />
        </Suspense>
        <p className="text-sm text-zinc-500">
          {dict.home.webStart}{' '}
          <Link href={`/${lang}/login`} className="underline">
            {dict.home.webStartLink}
          </Link>
        </p>
      </section>
      <p className="mt-6 text-zinc-500">{dict.home.points}</p>
      <p className="mt-2 text-zinc-500">{dict.home.testnet}</p>
      <section className="mt-10">
        <h2 className="text-xl font-semibold">{dict.quests.title}</h2>
        <Suspense fallback={<p aria-busy="true">…</p>}>
          <Quests lang={lang} />
        </Suspense>
      </section>
    </main>
  )
}

async function Notices({ lang, searchParams }: { lang: Locale; searchParams: PageProps<'/[lang]'>['searchParams'] }) {
  const dict = getDictionary(lang)
  const q = await searchParams
  const ref = normalizeReferralCode(q.ref)
  return (
    <>
      {q.withdrawn === '1' && (
        <p role="status" className="mt-4 rounded bg-zinc-100 p-3" data-status="withdrawn">
          {dict.home.withdrawn}
        </p>
      )}
      {ref && (
        <p role="status" className="mt-4 rounded bg-emerald-50 p-3" data-status="referral-saved">
          {fill(dict.home.referralSaved, ref)}
        </p>
      )}
    </>
  )
}

async function StartPrompt({ lang }: { lang: Locale }) {
  await connection()
  const dict = getDictionary(lang)
  return <CopyText text={startPrompt(lang, appDeps().publicOrigin)} label={dict.referral.copy} copied={dict.referral.copied} testId="start-prompt" />
}

async function Quests({ lang }: { lang: Locale }) {
  await connection()
  const dict = getDictionary(lang)
  const deps = appDeps()
  const quests = await publicQuests(deps.db, lang, new Date(deps.now() * 1000))
  if (quests.length === 0) return <p className="mt-3" data-status="empty">{dict.home.noQuests}</p>
  return (
    <ul className="mt-4 flex flex-col gap-4">
      {quests.map((q) => (
        <QuestCard key={q.id} q={q} lang={lang} dict={dict} />
      ))}
    </ul>
  )
}
