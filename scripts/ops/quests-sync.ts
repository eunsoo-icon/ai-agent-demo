// pnpm quests:sync [--yes] [--dry-run] [--operator NAME]
// Shows how config/quests.ts differs from the database and applies it after confirmation
// (FR-OPS-01, UC-06, design §6.1, §12.3). Each new or changed quest gets a `quest.updated` audit.

import { parseArgs } from 'node:util'

import { QUESTS } from '../../config/quests'

import { applyQuestSync, diffQuests, formatQuestDiff } from '@/server/ops/questSync'

import { confirm, connect, run } from './cli'

void run(async () => {
  const o = parseArgs({
    options: { yes: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, operator: { type: 'string' }, help: { type: 'boolean' } },
  }).values
  if (o.help) return console.log('pnpm quests:sync [--yes] [--dry-run] [--operator NAME]')
  const { db, close, host } = connect()
  try {
    const diff = await diffQuests(db, QUESTS)
    console.log(`[ops] database host ${host}`)
    console.log(formatQuestDiff(diff))
    if (diff.changes.length === 0 || o['dry-run']) return
    if (!o.yes && !(await confirm(`Apply ${diff.changes.length} change(s)?`))) return console.log('[ops] nothing applied')
    const applied = await applyQuestSync(db, QUESTS, o.operator ?? 'cli', new Date())
    console.log(`[ops] applied ${applied.changes.length} change(s): ${applied.changes.map((c) => c.id).join(', ')}`)
  } finally {
    await close()
  }
})
