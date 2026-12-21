import 'server-only'

import { count, desc, eq, gte, sql } from 'drizzle-orm'

import type { Db } from '@/server/db/client'
import { apiUsageHourly, quests, referrals } from '@/server/db/schema'
import { globalGasBudgetWei } from '@/server/settings/settings'

// `pnpm ops:report` (FR-OPS-02, FR-OPS-04, SC-04, design §12.3): requests and error rates per agent
// and per subject, gas per quest against its budget, and referral counts. Subjects appear only as
// their pseudonymous id.

export interface UsageLine {
  key: string
  requests: number
  clientErrorRate: number
  serverErrorRate: number
}

export interface GasLine {
  questId: string
  status: string
  spentWei: bigint
  budgetWei: bigint
  /** Spent / budget in percent; null without a budget. */
  percent: number | null
}

export interface OpsReport {
  since: Date
  byClient: UsageLine[]
  bySubject: UsageLine[]
  gas: GasLine[]
  gasTotal: { spentWei: bigint; budgetWei: bigint | null; percent: number | null }
  referrals: { attributed: number; rewarded: number; void: Record<string, number> }
}

const pct = (part: bigint, whole: bigint) => (whole > 0n ? Number((part * 10000n) / whole) / 100 : null)

async function usage(db: Db, since: Date, column: typeof apiUsageHourly.clientId | typeof apiUsageHourly.subjectKey, limit: number) {
  const requests = sql<number>`sum(${apiUsageHourly.ok} + ${apiUsageHourly.clientError} + ${apiUsageHourly.serverError})::int`
  const rows = await db
    .select({
      key: column,
      requests,
      clientError: sql<number>`sum(${apiUsageHourly.clientError})::int`,
      serverError: sql<number>`sum(${apiUsageHourly.serverError})::int`,
    })
    .from(apiUsageHourly)
    .where(gte(apiUsageHourly.bucket, since))
    .groupBy(column)
    .orderBy(desc(requests), column)
    .limit(limit)
  return rows.map((r) => ({
    key: r.key,
    requests: Number(r.requests),
    clientErrorRate: r.requests ? Number(r.clientError) / Number(r.requests) : 0,
    serverErrorRate: r.requests ? Number(r.serverError) / Number(r.requests) : 0,
  }))
}

export async function opsReport(db: Db, since: Date, limit = 20): Promise<OpsReport> {
  const byClient = await usage(db, since, apiUsageHourly.clientId, limit)
  const bySubject = await usage(db, since, apiUsageHourly.subjectKey, limit)

  const onchain = await db.select().from(quests).where(eq(quests.kind, 'onchain')).orderBy(quests.id)
  const gas = onchain.map((q) => {
    const spentWei = BigInt(q.gasSpentWei)
    const budgetWei = BigInt(q.gasBudgetWei)
    return { questId: q.id, status: q.status, spentWei, budgetWei, percent: pct(spentWei, budgetWei) }
  })
  const spentWei = gas.reduce((s, g) => s + g.spentWei, 0n)
  const globalBudget = await globalGasBudgetWei(db)

  const refRows = await db
    .select({ status: referrals.status, reason: referrals.voidReason, n: count() })
    .from(referrals)
    .where(gte(referrals.attributedAt, since))
    .groupBy(referrals.status, referrals.voidReason)
  const void_: Record<string, number> = {}
  let attributed = 0
  let rewarded = 0
  for (const r of refRows) {
    attributed += r.n
    if (r.status === 'rewarded') rewarded += r.n
    if (r.status === 'void' && r.reason) void_[r.reason] = (void_[r.reason] ?? 0) + r.n
  }

  return {
    since,
    byClient,
    bySubject,
    gas,
    gasTotal: { spentWei, budgetWei: globalBudget, percent: globalBudget === null ? null : pct(spentWei, globalBudget) },
    referrals: { attributed, rewarded, void: void_ },
  }
}

const rate = (r: number) => `${(r * 100).toFixed(1)}%`
const eth = (wei: bigint) => `${(Number(wei) / 1e18).toFixed(6)} ETH`

function table(head: string[], rows: string[][]): string {
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd()
  return [line(head), line(widths.map((w) => '-'.repeat(w))), ...rows.map(line)].join('\n')
}

export function formatOpsReport(r: OpsReport): string {
  const usageRows = (lines: UsageLine[]) => lines.map((l) => [l.key, String(l.requests), rate(l.clientErrorRate), rate(l.serverErrorRate)])
  return [
    `agent-quest ops report since ${r.since.toISOString()}`,
    '',
    'Requests by agent (client_id, "-" = unverified)',
    table(['client_id', 'requests', '4xx', '5xx'], usageRows(r.byClient)),
    '',
    'Requests by subject ("-" = signed out)',
    table(['subject', 'requests', '4xx', '5xx'], usageRows(r.bySubject)),
    '',
    'Gas (all time, sponsored)',
    table(
      ['quest', 'status', 'spent', 'budget', 'used'],
      r.gas.map((g) => [g.questId, g.status, eth(g.spentWei), eth(g.budgetWei), g.percent === null ? '-' : `${g.percent}%`]),
    ),
    `total ${eth(r.gasTotal.spentWei)}` +
      (r.gasTotal.budgetWei === null ? ' (no global budget)' : ` of ${eth(r.gasTotal.budgetWei)} (${r.gasTotal.percent}%)`),
    '',
    'Referrals attributed in the period',
    `attributed ${r.referrals.attributed}, rewarded ${r.referrals.rewarded}` +
      (Object.keys(r.referrals.void).length
        ? `, void ${Object.entries(r.referrals.void)
            .map(([k, v]) => `${k} ${v}`)
            .join(', ')}`
        : ''),
  ].join('\n')
}

/** `24h`, `7d`, `90m` → the start of the window. */
export function parseSince(text: string, now: Date): Date {
  const m = /^(\d{1,4})([mhd])$/.exec(text)
  if (!m) throw new Error('--since must look like 90m, 24h or 7d')
  const unit = { m: 60, h: 3600, d: 86400 }[m[2] as 'm' | 'h' | 'd']
  return new Date(now.getTime() - Number(m[1]) * unit * 1000)
}
