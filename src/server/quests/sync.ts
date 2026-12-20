import 'server-only'

import { sql } from 'drizzle-orm'

import type { QuestDefinition } from '../../../config/quests'

import type { Db } from '@/server/db/client'
import { quests } from '@/server/db/schema'

// config/quests.ts -> quests table (design §6.1). Counters (reserved, paid, gas spent) are owned by
// the service and never written here. Quests missing from the config are left alone because
// participations reference them; the report lists them.

export interface SyncReport {
  upserted: string[]
  notInConfig: string[]
}

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/

export function validateDefinitions(defs: QuestDefinition[]): void {
  const seen = new Set<string>()
  for (const d of defs) {
    if (!ID.test(d.id)) throw new Error(`quest id ${d.id}: must be a lowercase slug`)
    if (seen.has(d.id)) throw new Error(`quest id ${d.id}: listed twice`)
    seen.add(d.id)
    if ((d.kind === 'onchain') !== (d.template !== null)) throw new Error(`quest ${d.id}: template is required exactly for onchain quests`)
    if (!/^\d+$/.test(d.gasBudgetWei)) throw new Error(`quest ${d.id}: gasBudgetWei must be a decimal integer string`)
    if (Number.isNaN(Date.parse(d.startsAt)) || (d.endsAt !== null && Number.isNaN(Date.parse(d.endsAt)))) {
      throw new Error(`quest ${d.id}: startsAt/endsAt must be ISO 8601`)
    }
  }
}

export async function syncQuests(db: Db, defs: QuestDefinition[], now: Date = new Date()): Promise<SyncReport> {
  validateDefinitions(defs)
  const upserted: string[] = []
  await db.transaction(async (tx) => {
    for (const d of defs) {
      const values = {
        kind: d.kind,
        status: d.status,
        // An operator re-activating a quest clears the pause reason (design §6.6 "재개").
        pauseReason: d.status === 'paused' ? 'operator' : null,
        startsAt: new Date(d.startsAt),
        endsAt: d.endsAt ? new Date(d.endsAt) : null,
        rewardPoints: d.rewardPoints,
        rewardCapPoints: d.rewardCapPoints,
        templateId: d.template,
        gasBudgetWei: d.gasBudgetWei,
        content: {
          title: d.title,
          description: d.description,
          ...(d.partner ? { partner: d.partner } : {}),
          ...(d.referral ? { referral: d.referral } : {}),
        },
        updatedAt: now,
      }
      await tx
        .insert(quests)
        .values({ id: d.id, ...values })
        .onConflictDoUpdate({ target: quests.id, set: values })
      upserted.push(d.id)
    }
  })
  const ids = new Set(defs.map((d) => d.id))
  const all = await db.select({ id: quests.id }).from(quests).orderBy(sql`${quests.id}`)
  return { upserted, notInConfig: all.map((r) => r.id).filter((id) => !ids.has(id)) }
}
