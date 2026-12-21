import Link from 'next/link'

import type { Dictionary } from '@/i18n/dictionary'
import type { Locale } from '@/i18n/locales'
import type { WebQuestSummary } from '@/server/quests/web'

/** A quest in a public list, with its state as text and data-* (design §8.5 rule 2). */
export function QuestCard({ q, lang, dict }: { q: WebQuestSummary; lang: Locale; dict: Dictionary }) {
  return (
    <li className="rounded border border-zinc-300 p-4" data-quest-id={q.id} data-joinable={q.reason === null} data-kind={q.kind}>
      <Link href={`/${lang}/quests/${q.id}`} className="font-semibold underline">
        {q.title}
      </Link>
      <span className="ml-2 text-sm text-zinc-500">· {dict.quests.reward.replace('{name}', String(q.rewardPoints))}</span>
      <p className="mt-1 text-sm">{q.description}</p>
      {q.reason && <p className="mt-1 text-sm text-zinc-500">{dict.quests.unavailable[q.reason]}</p>}
    </li>
  )
}
