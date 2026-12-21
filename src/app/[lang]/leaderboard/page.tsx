import { notFound } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'

import { getDictionary } from '@/i18n/dictionary'
import { isLocale, type Locale } from '@/i18n/locales'
import { appDeps } from '@/server/context'
import { leaderboard } from '@/server/points/service'
import { currentWebSession, sessionAccount } from '@/server/web/session'

// Leaderboard (FR-RWD-03, design §7.3, §8.1): pseudonymous handles only, withdrawn subjects left out.

export default async function LeaderboardPage({ params }: PageProps<'/[lang]/leaderboard'>) {
  const { lang } = await params
  if (!isLocale(lang)) notFound()
  const dict = getDictionary(lang)
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-12 font-sans">
      <h1 className="text-2xl font-semibold">{dict.leaderboard.title}</h1>
      <p className="mt-2 text-sm text-zinc-500">{dict.me.pointsNote}</p>
      <Suspense fallback={<p aria-busy="true">…</p>}>
        <Board lang={lang} />
      </Suspense>
    </main>
  )
}

async function Board({ lang }: { lang: Locale }) {
  await connection()
  const dict = getDictionary(lang)
  const deps = appDeps()
  const session = await currentWebSession()
  const account = session ? await sessionAccount(session) : null
  const board = await leaderboard(deps.db, new Date(deps.now() * 1000), account?.subjectId)
  return (
    <>
      {board.me && (
        <p className="mt-4" data-my-rank={board.me.rank ?? ''}>
          {dict.leaderboard.me}: <strong>{board.me.handle}</strong> · {board.me.rank ? `#${board.me.rank}` : dict.leaderboard.unranked} ·{' '}
          {board.me.points}
        </p>
      )}
      {board.entries.length === 0 ? (
        <p className="mt-6" data-status="empty">
          {dict.leaderboard.empty}
        </p>
      ) : (
        <table className="mt-6 w-full text-sm">
          <thead>
            <tr className="text-left text-zinc-500">
              <th className="py-1 font-normal">{dict.leaderboard.rank}</th>
              <th className="py-1 font-normal">{dict.leaderboard.handle}</th>
              <th className="py-1 text-right font-normal">{dict.leaderboard.points}</th>
            </tr>
          </thead>
          <tbody>
            {board.entries.map((e) => (
              <tr key={e.handle} data-rank={e.rank} data-handle={e.handle}>
                <td className="py-1">{e.rank}</td>
                <td className="py-1 font-mono">{e.handle}</td>
                <td className="py-1 text-right font-mono">{e.points}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}
