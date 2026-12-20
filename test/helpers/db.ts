import { fileURLToPath } from 'node:url'

import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'

import type { Db } from '@/server/db/client'
import * as schema from '@/server/db/schema'

const MIGRATIONS = fileURLToPath(new URL('../../drizzle', import.meta.url))

export type TestDb = { db: Db; client: PGlite; close: () => Promise<void> }

/** Fresh in-process Postgres with every committed migration applied (design §13.1). */
export async function createTestDb(): Promise<TestDb> {
  const client = new PGlite()
  const db = drizzle(client, { schema })
  await migrate(db, { migrationsFolder: MIGRATIONS })
  return { db: db as unknown as Db, client, close: () => client.close() }
}
