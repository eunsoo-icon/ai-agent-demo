import 'server-only'

import { isDeepStrictEqual } from 'node:util'

import type { QuestDefinition } from '../../../config/quests'

import { recordAudit } from '@/server/audit/audit'
import type { Db } from '@/server/db/client'
import { quests } from '@/server/db/schema'
import { syncQuests, validateDefinitions } from '@/server/quests/sync'

// `pnpm quests:sync` (FR-OPS-01, UC-06, design §6.1, §12.3): shows how config/quests.ts differs
// from the database, then applies it with one `quest.updated` audit event per new or changed quest.

export interface QuestChange {
  id: string
  change: 'new' | 'changed'
  /** Field: [database, config]. Empty for a new quest. */
  fields: Record<string, [unknown, unknown]>
}

export interface QuestDiff {
  changes: QuestChange[]
  unchanged: string[]
  notInConfig: string[]
}

type Row = typeof quests.$inferSelect

function configured(d: QuestDefinition): Record<string, unknown> {
  return {
    kind: d.kind,
    status: d.status,
    startsAt: new Date(d.startsAt).toISOString(),
    endsAt: d.endsAt ? new Date(d.endsAt).toISOString() : null,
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
  }
}

function stored(r: Row): Record<string, unknown> {
  return {
    kind: r.kind,
    // A quest the service paused (gas budget) differs from an `active` config: syncing resumes it.
    status: r.status === 'paused' && r.pauseReason && r.pauseReason !== 'operator' ? `paused (${r.pauseReason})` : r.status,
    startsAt: r.startsAt.toISOString(),
    endsAt: r.endsAt ? r.endsAt.toISOString() : null,
    rewardPoints: r.rewardPoints,
    rewardCapPoints: r.rewardCapPoints,
    templateId: r.templateId,
    gasBudgetWei: r.gasBudgetWei,
    content: r.content,
  }
}

export async function diffQuests(db: Db, defs: QuestDefinition[]): Promise<QuestDiff> {
  validateDefinitions(defs)
  const rows = new Map((await db.select().from(quests)).map((r) => [r.id, r]))
  const changes: QuestChange[] = []
  const unchanged: string[] = []
  for (const d of defs) {
    const row = rows.get(d.id)
    if (!row) {
      changes.push({ id: d.id, change: 'new', fields: {} })
      continue
    }
    const want = configured(d)
    const have = stored(row)
    const fields: Record<string, [unknown, unknown]> = {}
    for (const k of Object.keys(want)) if (!isDeepStrictEqual(have[k], want[k])) fields[k] = [have[k], want[k]]
    if (Object.keys(fields).length > 0) changes.push({ id: d.id, change: 'changed', fields })
    else unchanged.push(d.id)
  }
  const ids = new Set(defs.map((d) => d.id))
  return { changes, unchanged, notInConfig: [...rows.keys()].filter((id) => !ids.has(id)).sort() }
}

/** Applies the config; the diff and the audit events come from the same transaction. */
export async function applyQuestSync(db: Db, defs: QuestDefinition[], operator: string, now: Date): Promise<QuestDiff> {
  return db.transaction(async (tx) => {
    const diff = await diffQuests(tx, defs)
    if (diff.changes.length === 0) return diff
    await syncQuests(tx, defs, now)
    for (const c of diff.changes) {
      await recordAudit(tx, {
        type: 'quest.updated',
        actor: { type: 'operator', id: operator },
        target: { type: 'quest', id: c.id },
        metadata: { questId: c.id },
        at: now,
      })
    }
    return diff
  })
}

export function formatQuestDiff(diff: QuestDiff): string {
  const lines: string[] = []
  for (const c of diff.changes) {
    lines.push(`${c.change === 'new' ? '+' : '~'} ${c.id}${c.change === 'new' ? ' (new)' : ''}`)
    for (const [k, [from, to]] of Object.entries(c.fields)) lines.push(`    ${k}: ${JSON.stringify(from)} -> ${JSON.stringify(to)}`)
  }
  if (diff.unchanged.length) lines.push(`= unchanged: ${diff.unchanged.join(', ')}`)
  if (diff.notInConfig.length) lines.push(`! in the database but not in config (left as is): ${diff.notInConfig.join(', ')}`)
  if (diff.changes.length === 0) lines.push('No changes.')
  return lines.join('\n')
}
