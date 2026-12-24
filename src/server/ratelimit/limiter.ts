import 'server-only'

import { and, eq, lt, sql } from 'drizzle-orm'

import type { RateLimit } from '../../../config/limits'

import type { Db } from '@/server/db/client'
import { rateLimitCounters } from '@/server/db/schema'
import { ApiError } from '@/server/http/errors'

// Fixed-window counters in Postgres, shared by every function instance (design §11.2, §2.5).

export interface Hit {
  count: number
  remaining: number
  /** Seconds until the current window ends, at least 1. */
  resetSec: number
}

/** Chance that a hit also deletes counters older than a day (design §11.3 opportunistic cleanup). */
const CLEANUP_PROBABILITY = 0.01

export async function hit(db: Db, limit: RateLimit, key: string, nowSec: number, random = Math.random): Promise<Hit> {
  const windowStart = Math.floor(nowSec / limit.windowSec) * limit.windowSec
  const rows = await db
    .insert(rateLimitCounters)
    .values({ key: `${limit.name}:${key}`, windowStart: new Date(windowStart * 1000), count: 1 })
    .onConflictDoUpdate({
      target: [rateLimitCounters.key, rateLimitCounters.windowStart],
      set: { count: sql`${rateLimitCounters.count} + 1` },
    })
    .returning({ count: rateLimitCounters.count })
  if (random() < CLEANUP_PROBABILITY) {
    await db.delete(rateLimitCounters).where(lt(rateLimitCounters.windowStart, new Date((nowSec - 86_400) * 1000)))
  }
  const count = rows[0].count
  return {
    count,
    remaining: Math.max(0, limit.limit - count),
    resetSec: Math.max(1, windowStart + limit.windowSec - nowSec),
  }
}

/**
 * RateLimit-Policy / RateLimit fields, draft-ietf-httpapi-ratelimit-headers-12 (2026-11-20):
 * `"name";q=<quota>;w=<window>` and `"name";a=<available>`.
 */
export function rateLimitHeaders(limit: RateLimit, h: Hit): Record<string, string> {
  return {
    'RateLimit-Policy': `"${limit.name}";q=${limit.limit};w=${limit.windowSec}`,
    RateLimit: `"${limit.name}";a=${h.remaining}`,
  }
}

/**
 * Throws 429 when the current window is already used up, without counting. For events that are only
 * known to count afterwards (a wrong code): check first, then `hit` when it was one.
 */
export async function assertNotExhausted(db: Db, limit: RateLimit, key: string, nowSec: number): Promise<void> {
  const windowStart = Math.floor(nowSec / limit.windowSec) * limit.windowSec
  const [row] = await db
    .select({ count: rateLimitCounters.count })
    .from(rateLimitCounters)
    .where(and(eq(rateLimitCounters.key, `${limit.name}:${key}`), eq(rateLimitCounters.windowStart, new Date(windowStart * 1000))))
    .limit(1)
  if ((row?.count ?? 0) >= limit.limit) {
    throw new ApiError('rate_limited', `Too many requests (${limit.name}). Retry after the indicated time.`, {
      retryAfterSec: Math.max(1, windowStart + limit.windowSec - nowSec),
    })
  }
}

/** Counts one event and throws 429 `rate_limited` with an integer Retry-After once over the limit. */
export async function enforce(db: Db, limit: RateLimit, key: string, nowSec: number): Promise<Hit> {
  const h = await hit(db, limit, key, nowSec)
  if (h.count > limit.limit) {
    throw new ApiError('rate_limited', `Too many requests (${limit.name}). Retry after the indicated time.`, {
      retryAfterSec: h.resetSec,
      headers: rateLimitHeaders(limit, h),
    })
  }
  return h
}
