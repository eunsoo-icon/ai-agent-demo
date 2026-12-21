import 'server-only'

import { and, asc, eq, ne } from 'drizzle-orm'

import type { Locale } from '@/i18n/locales'
import type { Db } from '@/server/db/client'
import { quests } from '@/server/db/schema'

import { unavailableReason, type QuestDto } from './service'

// Quest rows for the public web pages (design §8.1 home and quest detail), in the page language.

export interface WebQuestSummary {
  id: string
  kind: 'signup' | 'onchain' | 'referral'
  title: string
  description: string
  rewardPoints: number
  startsAt: Date
  endsAt: Date | null
  status: string
  partner: { name: string; mock: boolean } | null
  reason: QuestDto['unavailable_reason']
}

function summary(q: typeof quests.$inferSelect, lang: Locale, now: Date): WebQuestSummary {
  return {
    id: q.id,
    kind: q.kind,
    title: q.content.title[lang],
    description: q.content.description[lang],
    rewardPoints: q.rewardPoints,
    startsAt: q.startsAt,
    endsAt: q.endsAt,
    status: q.status,
    partner: q.content.partner ?? null,
    reason: unavailableReason(q, now),
  }
}

export async function publicQuests(db: Db, lang: Locale, now: Date): Promise<WebQuestSummary[]> {
  const rows = await db.select().from(quests).where(ne(quests.status, 'draft')).orderBy(asc(quests.startsAt), asc(quests.id))
  return rows.map((q) => summary(q, lang, now))
}

export async function publicQuest(db: Db, id: string, lang: Locale, now: Date): Promise<WebQuestSummary | null> {
  const [q] = await db
    .select()
    .from(quests)
    .where(and(eq(quests.id, id), ne(quests.status, 'draft')))
    .limit(1)
  return q ? summary(q, lang, now) : null
}
