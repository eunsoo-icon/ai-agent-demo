import 'server-only'

import { and, desc, eq, lt, sql } from 'drizzle-orm'
import { z } from 'zod'

import type { Db } from '@/server/db/client'
import { LEDGER_REASONS, participations, pointsLedger, subjects } from '@/server/db/schema'
import { ApiError } from '@/server/http/errors'

// Point history and leaderboard (FR-RWD-02, FR-RWD-03, design §7.1, §7.3). Points have no cash
// value and are used only for rank (FR-RWD-04).

export const HISTORY_PAGE = 20
export const LEADERBOARD_SIZE = 100

export const PointsEntrySchema = z.object({
  id: z.string(),
  delta: z.number().int(),
  reason: z.enum(LEDGER_REASONS),
  quest_id: z.string().nullable().describe('The quest behind the entry; null for operator adjustments.'),
  created_at: z.string(),
})
export const PointsHistorySchema = z
  .object({ entries: z.array(PointsEntrySchema), next_cursor: z.string().nullable() })
  .meta({ id: 'PointsHistory' })

export const LeaderboardSchema = z
  .object({
    entries: z.array(z.object({ rank: z.number().int(), handle: z.string(), points: z.number().int() })),
    me: z
      .object({ rank: z.number().int().nullable(), handle: z.string(), points: z.number().int() })
      .nullable()
      .describe('Your own place. Present with an access token that has profile:read; rank is null with no points.'),
    generated_at: z.string(),
  })
  .meta({ id: 'Leaderboard' })

export type PointsEntry = z.infer<typeof PointsEntrySchema>

function decodeCursor(cursor: string): number {
  const id = Number(Buffer.from(cursor, 'base64url').toString())
  if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError('invalid_request', 'invalid cursor')
  return id
}

/** Newest first; `quest_id` is the participation's quest, 'referral' for referral rewards. */
export async function pointsHistory(db: Db, subjectId: string, cursor: string | null, limit = HISTORY_PAGE) {
  const before = cursor ? decodeCursor(cursor) : null
  const rows = await db
    .select({
      id: pointsLedger.id,
      delta: pointsLedger.delta,
      reason: pointsLedger.reason,
      sourceType: pointsLedger.sourceType,
      questId: participations.questId,
      createdAt: pointsLedger.createdAt,
    })
    .from(pointsLedger)
    .leftJoin(
      participations,
      and(eq(pointsLedger.sourceType, 'participation'), sql`${participations.id}::text = ${pointsLedger.sourceId}`),
    )
    .where(and(eq(pointsLedger.subjectId, subjectId), before ? lt(pointsLedger.id, before) : undefined))
    .orderBy(desc(pointsLedger.id))
    .limit(limit + 1)
  const page = rows.slice(0, limit)
  const entries: PointsEntry[] = page.map((r) => ({
    id: String(r.id),
    delta: r.delta,
    reason: r.reason,
    quest_id: r.sourceType === 'referral' ? 'referral' : (r.questId ?? null),
    created_at: r.createdAt.toISOString(),
  }))
  const next = rows.length > limit ? Buffer.from(String(page[page.length - 1].id)).toString('base64url') : null
  return { entries, next_cursor: next }
}

type Ranked = { subjectId: string; handle: string; points: number; rank: number }

/**
 * Subjects with points above zero, withdrawn ones left out (design §4.4, Q-11). Ties go to whoever
 * reached the total first (the last ledger row of the subject), then to the older row id.
 */
async function ranked(db: Db, where: ReturnType<typeof sql> | undefined, limit: number | null): Promise<Ranked[]> {
  type Row = { subject_id: string; handle: string; points: string; rank: string }
  // node-postgres and PGlite both answer with { rows } (the Db type leaves the result unknown).
  const result = (await db.execute(sql`
    WITH totals AS (
      SELECT l.subject_id, s.handle, sum(l.delta) AS points, max(l.created_at) AS reached, max(l.id) AS last_id
        FROM ${pointsLedger} l
        JOIN ${subjects} s ON s.id = l.subject_id
       WHERE s.anonymized_at IS NULL
       GROUP BY l.subject_id, s.handle
      HAVING sum(l.delta) > 0
    ), ranked AS (
      SELECT subject_id, handle, points, row_number() OVER (ORDER BY points DESC, reached ASC, last_id ASC) AS rank
        FROM totals
    )
    SELECT subject_id, handle, points, rank FROM ranked
    ${where ? sql`WHERE ${where}` : sql``}
    ORDER BY rank
    ${limit ? sql`LIMIT ${limit}` : sql``}
  `)) as unknown as { rows: Row[] }
  return result.rows.map((r) => ({ subjectId: r.subject_id, handle: r.handle, points: Number(r.points), rank: Number(r.rank) }))
}

export async function leaderboard(db: Db, now: Date, meSubjectId?: string): Promise<z.infer<typeof LeaderboardSchema>> {
  const top = await ranked(db, undefined, LEADERBOARD_SIZE)
  let me: z.infer<typeof LeaderboardSchema>['me'] = null
  if (meSubjectId) {
    const [mine] = await ranked(db, sql`subject_id = ${meSubjectId}`, 1)
    if (mine) me = { rank: mine.rank, handle: mine.handle, points: mine.points }
    else {
      const [s] = await db.select({ handle: subjects.handle }).from(subjects).where(eq(subjects.id, meSubjectId)).limit(1)
      if (s) me = { rank: null, handle: s.handle, points: 0 }
    }
  }
  return {
    entries: top.map(({ rank, handle, points }) => ({ rank, handle, points })),
    me,
    generated_at: now.toISOString(),
  }
}
