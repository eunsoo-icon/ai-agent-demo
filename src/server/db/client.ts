import 'server-only'

import { drizzle } from 'drizzle-orm/node-postgres'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import { Pool } from 'pg'

import { getEnv } from '@/server/config/env'
import { createLogger } from '@/server/log'

import * as schema from './schema'

/** Database handle accepted by service functions. Both node-postgres and PGlite satisfy it. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>

const log = createLogger('db')

let cached: Db | undefined

/**
 * Shared database for the running app. One small pool per function instance; Neon's pooled
 * endpoint multiplexes across instances (design §2.2).
 */
export function getDb(): Db {
  if (cached) return cached
  const url = getEnv().DATABASE_URL
  if (!url) throw new Error('DATABASE_URL is not set')
  const pool = new Pool({ connectionString: url, max: 3, idleTimeoutMillis: 10_000 })
  pool.on('error', (err) => log.error('idle client error', { error: err }))
  cached = drizzle(pool, { schema })
  return cached
}
