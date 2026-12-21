import { existsSync } from 'node:fs'

import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'

import type { Db } from '@/server/db/client'
import * as schema from '@/server/db/schema'

// Shared setup for the operator scripts (design §12.3). They run on an operator's machine against
// the database in DATABASE_URL_UNPOOLED (else DATABASE_URL) from .env.local. Connection strings are
// never printed. Behind WARP, set NODE_EXTRA_CA_CERTS first.

export function loadEnv(): void {
  if (existsSync('.env.local')) process.loadEnvFile('.env.local')
}

export function connect(): { db: Db; close: () => Promise<void>; host: string } {
  loadEnv()
  const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL_UNPOOLED or DATABASE_URL must be set (.env.local)')
  const pool = new Pool({ connectionString: url, max: 1 })
  return { db: drizzle(pool, { schema }) as unknown as Db, close: () => pool.end(), host: new URL(url).hostname }
}

export async function run(main: () => Promise<void>): Promise<void> {
  try {
    await main()
  } catch (err) {
    console.error(`[ops] ${err instanceof Error ? err.message : String(err)}`)
    process.exitCode = 1
  }
}

export async function confirm(question: string): Promise<boolean> {
  const { createInterface } = await import('node:readline/promises')
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try {
    return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim())
  } finally {
    rl.close()
  }
}
