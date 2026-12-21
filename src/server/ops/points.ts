import 'server-only'

import { randomUUID } from 'node:crypto'

import { eq, sql } from 'drizzle-orm'

import { recordAudit } from '@/server/audit/audit'
import type { Db } from '@/server/db/client'
import { pointsLedger, subjects } from '@/server/db/schema'

// Operator point adjustment (FR-OPS-03, design §12.3): a new `adjustment` ledger row with a note
// and an audit event. The ledger is append-only, so a correction is always a new row.

export const MAX_ADJUSTMENT = 100_000

export interface Adjustment {
  subjectId: string
  delta: number
  note: string
  operator: string
  now: Date
}

export async function adjustPoints(db: Db, a: Adjustment): Promise<{ ledgerId: number; balance: number }> {
  if (!Number.isSafeInteger(a.delta) || a.delta === 0 || Math.abs(a.delta) > MAX_ADJUSTMENT) {
    throw new Error(`delta must be a non-zero integer within ±${MAX_ADJUSTMENT}`)
  }
  const note = a.note.trim()
  if (note.length === 0 || note.length > 200) throw new Error('reason must be 1-200 characters')
  if (!/^[\w.@-]{1,64}$/.test(a.operator)) throw new Error('operator must be a short name')

  return db.transaction(async (tx) => {
    const [subject] = await tx.select().from(subjects).where(eq(subjects.id, a.subjectId)).limit(1)
    if (!subject) throw new Error('no such subject')
    if (subject.anonymizedAt) throw new Error('the subject has withdrawn')
    const [row] = await tx
      .insert(pointsLedger)
      .values({
        subjectId: a.subjectId,
        delta: a.delta,
        reason: 'adjustment',
        sourceType: 'operator',
        sourceId: randomUUID(),
        note,
        createdBy: 'operator',
        createdAt: a.now,
      })
      .returning({ id: pointsLedger.id })
    await recordAudit(tx, {
      type: 'points.adjusted',
      subjectId: a.subjectId,
      actor: { type: 'operator', id: a.operator },
      target: { type: 'ledger', id: String(row.id) },
      metadata: { delta: a.delta },
      at: a.now,
    })
    const [{ balance }] = await tx
      .select({ balance: sql<string>`coalesce(sum(${pointsLedger.delta}), 0)` })
      .from(pointsLedger)
      .where(eq(pointsLedger.subjectId, a.subjectId))
    return { ledgerId: row.id, balance: Number(balance) }
  })
}
