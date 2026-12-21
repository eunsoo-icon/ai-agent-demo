// pnpm ops:report [--since 24h] [--limit 20]
// Requests and error rates per agent and subject, gas per quest against its budget, referral counts
// (FR-OPS-02, FR-OPS-04, SC-04, design §12.3). Read-only.

import { parseArgs } from 'node:util'

import { formatOpsReport, opsReport, parseSince } from '@/server/ops/report'

import { connect, run } from './cli'

void run(async () => {
  const o = parseArgs({ options: { since: { type: 'string' }, limit: { type: 'string' }, help: { type: 'boolean' } } }).values
  if (o.help) return console.log('pnpm ops:report [--since 24h] [--limit 20]')
  const since = parseSince(o.since ?? '24h', new Date())
  const limit = Number(o.limit ?? 20)
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('--limit must be 1-1000')
  const { db, close } = connect()
  try {
    console.log(formatOpsReport(await opsReport(db, since, limit)))
  } finally {
    await close()
  }
})
