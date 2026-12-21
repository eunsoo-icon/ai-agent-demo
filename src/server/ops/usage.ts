import 'server-only'

import { eq, sql } from 'drizzle-orm'
import { after } from 'next/server'

import type { Db } from '@/server/db/client'
import { accounts, apiUsageHourly } from '@/server/db/schema'
import { createLogger } from '@/server/log'

import { callerOf } from './caller'

// Requests per hour, agent and subject (FR-OPS-02, design §12.3). The handler notes who called
// (caller.ts, after the Poppy checks pass); the wrapper adds one count after the response is sent.

const log = createLogger('ops')

export type UsageClass = 'ok' | 'client_error' | 'server_error'

export function usageClass(status: number): UsageClass {
  if (status >= 500) return 'server_error'
  if (status >= 400) return 'client_error'
  return 'ok'
}

export function hourBucket(at: Date): Date {
  const d = new Date(at)
  d.setUTCMinutes(0, 0, 0)
  return d
}

/** One count. `subject_key` is the pseudonymous subject, not the account, so it outlives withdrawal. */
export async function recordUsage(
  db: Db,
  e: { at: Date; clientId: string | null; accountId: string | null; route: string; status: number },
): Promise<void> {
  let subjectKey = '-'
  if (e.accountId) {
    const [a] = await db.select({ subjectId: accounts.subjectId }).from(accounts).where(eq(accounts.id, e.accountId)).limit(1)
    if (a) subjectKey = a.subjectId
  }
  const cls = usageClass(e.status)
  const column = { ok: apiUsageHourly.ok, client_error: apiUsageHourly.clientError, server_error: apiUsageHourly.serverError }[cls]
  const key = cls === 'ok' ? 'ok' : cls === 'client_error' ? 'clientError' : 'serverError'
  await db
    .insert(apiUsageHourly)
    .values({ bucket: hourBucket(e.at), clientId: e.clientId ?? '-', subjectKey, route: e.route, [key]: 1 })
    .onConflictDoUpdate({
      target: [apiUsageHourly.bucket, apiUsageHourly.clientId, apiUsageHourly.subjectKey, apiUsageHourly.route],
      set: { [key]: sql`${column} + 1` },
    })
}

/**
 * Wraps an agent API handler so each response adds one count after it is sent. `route` is the
 * route pattern (e.g. /api/v1/quests/{questId}), never the concrete path. Counting never fails a
 * request.
 */
export function withUsage<A extends unknown[]>(
  route: string,
  handler: (request: Request, ...rest: A) => Promise<Response>,
  deps: () => { db: Db; now: () => number },
  schedule: (task: () => Promise<void>) => void = after,
): (request: Request, ...rest: A) => Promise<Response> {
  return async (request, ...rest) => {
    const res = await handler(request, ...rest)
    const caller = callerOf(request)
    schedule(async () => {
      try {
        const d = deps()
        await recordUsage(d.db, {
          at: new Date(d.now() * 1000),
          clientId: caller?.clientId ?? null,
          accountId: caller?.accountId ?? null,
          route,
          status: res.status,
        })
      } catch (err) {
        log.warn('usage not recorded', { route, error: err })
      }
    })
    return res
  }
}
