// Level 2 runner (design §13.2): an in-memory Postgres (PGlite over the wire protocol), the fake
// agent's metadata as local fixtures, and `next dev` with fake sign-in and fake wallets.
// Run by Playwright's webServer; stops everything on SIGINT/SIGTERM.

import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'

import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'

import type { QuestDefinition } from '../../config/quests'

import type { Db } from '@/server/db/client'
import * as schema from '@/server/db/schema'
import { syncQuests } from '@/server/quests/sync'

import { FakeAgent } from '../fake-agent/agent'

import { AGENT_KEYS_FILE, AGENT_OPTIONS, E2E_DB_PORT, E2E_ORIGIN, E2E_PORT, STATE_DIR } from './env'

const ROOT = `${process.cwd()}/`

const QUESTS: QuestDefinition[] = [
  {
    id: 'signup',
    kind: 'signup',
    status: 'active',
    startsAt: '2025-01-01T00:00:00Z', // before the real clock: the dev server uses Date.now()
    endsAt: null,
    rewardPoints: 100,
    rewardCapPoints: 100_000,
    template: null,
    gasBudgetWei: '0',
    title: { ko: '가입하기', en: 'Sign up' },
    description: { ko: '가입합니다.', en: 'Sign up.' },
  },
]

async function main() {
  mkdirSync(STATE_DIR, { recursive: true })

  const pg = new PGlite()
  const db = drizzle(pg, { schema })
  await migrate(db, { migrationsFolder: `${ROOT}drizzle` })
  await syncQuests(db as unknown as Db, QUESTS, new Date())
  // Next dev keeps separate module instances (and pools) for pages and route handlers. The socket
  // server serializes queries and keeps an open transaction to its own connection, so this is safe.
  const socket = new PGLiteSocketServer({ db: pg, port: E2E_DB_PORT, host: '127.0.0.1', maxConnections: 20 })
  await socket.start()

  const agent = await FakeAgent.create(AGENT_OPTIONS)
  const metadataFile = `${STATE_DIR}agent.json`
  const jwksFile = `${STATE_DIR}jwks.json`
  writeFileSync(metadataFile, JSON.stringify(agent.metadata()))
  writeFileSync(jwksFile, JSON.stringify(agent.jwks()))
  writeFileSync(AGENT_KEYS_FILE, JSON.stringify(await agent.exportKeys()))

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'development',
    PUBLIC_ORIGIN: E2E_ORIGIN,
    DATABASE_URL: `postgresql://postgres:postgres@127.0.0.1:${E2E_DB_PORT}/postgres?sslmode=disable`,
    // E2E_AUTH_PROVIDER=privy: a manual smoke run of the real Privy SDK (PRIVY_APP_ID from .env.local).
    AUTH_PROVIDER: process.env.E2E_AUTH_PROVIDER === 'privy' ? 'privy' : 'fake',
    WALLET_PROVIDER: 'fake',
    POPPY_TEST_CLIENT_OVERRIDES: JSON.stringify({ [agent.clientId]: metadataFile, [agent.jwksUri]: jwksFile }),
    IDENTITY_HMAC_KEYS: `1:${Buffer.alloc(32, 9).toString('base64')}`,
    NEXT_TELEMETRY_DISABLED: '1',
  }
  const next = spawn('pnpm', ['exec', 'next', 'dev', '--port', String(E2E_PORT)], { cwd: ROOT, env, stdio: 'inherit' })

  const stop = async () => {
    next.kill('SIGTERM')
    await socket.stop()
    await pg.close()
    process.exit(0)
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  next.on('exit', (code) => {
    console.error(`[e2e] next dev exited with ${code}`)
    process.exit(code ?? 1)
  })
}

main().catch((err) => {
  console.error('[e2e] runner failed', err)
  process.exit(1)
})
