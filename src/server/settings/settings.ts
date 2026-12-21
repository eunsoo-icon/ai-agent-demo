import 'server-only'

import { eq, sql } from 'drizzle-orm'

import type { Db } from '@/server/db/client'
import { settings } from '@/server/db/schema'

// Operator switches in the `settings` table (design §9.2, §12.2, §6.6). Absent rows mean the
// default: execution allowed, no global gas budget. Operators set them with SQL, e.g.
// INSERT INTO settings (key, value) VALUES ('global_gas_budget_wei', '"50000000000000000"')
//   ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now();

export async function isKillSwitchOn(db: Db): Promise<boolean> {
  const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, 'execution_kill_switch')).limit(1)
  return row?.value === true
}

/** Turns on-chain execution off. Never turned back on automatically (design §12.5). */
export async function turnKillSwitchOn(db: Db, now: Date): Promise<void> {
  await db
    .insert(settings)
    .values({ key: 'execution_kill_switch', value: true, updatedAt: now })
    .onConflictDoUpdate({ target: settings.key, set: { value: sql`'true'::jsonb`, updatedAt: now } })
}

/** Total gas budget over every on-chain quest, in wei, or null when the operator set none. */
export async function globalGasBudgetWei(db: Db): Promise<bigint | null> {
  const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, 'global_gas_budget_wei')).limit(1)
  const v = row?.value
  // Operators store a JSON string (wei exceeds 2^53); a small whole number is accepted as well.
  if (typeof v === 'string' && /^\d+$/.test(v)) return BigInt(v)
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return BigInt(v)
  return null
}
