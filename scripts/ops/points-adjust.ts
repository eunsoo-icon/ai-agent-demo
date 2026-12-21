// pnpm points:adjust --subject <uuid> --delta <int> --reason "<text>" [--operator NAME] [--yes]
// Adds an `adjustment` ledger row and a `points.adjusted` audit event (FR-OPS-03, design §12.3).
// The ledger is append-only: to undo, adjust again with the opposite delta.

import { parseArgs } from 'node:util'

import { adjustPoints } from '@/server/ops/points'

import { confirm, connect, run } from './cli'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

void run(async () => {
  // "--delta -10" (design §12.3) reads as two options to parseArgs; join it as "--delta=-10".
  const argv = process.argv.slice(2)
  const at = argv.indexOf('--delta')
  if (at >= 0 && /^-\d+$/.test(argv[at + 1] ?? '')) argv.splice(at, 2, `--delta=${argv[at + 1]}`)
  const o = parseArgs({
    args: argv,
    options: {
      subject: { type: 'string' },
      delta: { type: 'string' },
      reason: { type: 'string' },
      operator: { type: 'string' },
      yes: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  }).values
  if (o.help || !o.subject || !o.delta || !o.reason) {
    return console.log('pnpm points:adjust --subject <uuid> --delta <int> --reason "<text>" [--operator NAME] [--yes]')
  }
  if (!UUID.test(o.subject)) throw new Error('--subject must be a subject id (uuid)')
  if (!/^-?\d+$/.test(o.delta)) throw new Error('--delta must be an integer')
  const { db, close, host } = connect()
  try {
    console.log(`[ops] database host ${host}`)
    if (!o.yes && !(await confirm(`Adjust subject ${o.subject} by ${o.delta} ("${o.reason}")?`))) return console.log('[ops] nothing applied')
    const r = await adjustPoints(db, { subjectId: o.subject, delta: Number(o.delta), note: o.reason, operator: o.operator ?? 'cli', now: new Date() })
    console.log(`[ops] ledger row ${r.ledgerId} added, balance now ${r.balance}`)
  } finally {
    await close()
  }
})
