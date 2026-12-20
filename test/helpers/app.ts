import { handleGetQuest, handleListQuests } from '@/server/api/quests'
import { buildOpenApi } from '@/server/api/openapi'
import { withErrors } from '@/server/http/errors'
import { AgentKeyResolver } from '@/server/poppy/agentKeys'
import { handlePoppyJson } from '@/server/poppy/discovery'
import type { PoppyDeps } from '@/server/poppy/request'
import type { FetchJson } from '@/server/poppy/safeFetch'
import { DelegationCache } from '@/server/poppy/session'

import { createTestDb, type TestDb } from './db'

export const ORIGIN = 'https://quest.example'

export interface TestApp {
  deps: PoppyDeps
  testDb: TestDb
  /** Routes a Request to the same handler functions the Next route files call. */
  fetch: (request: Request) => Promise<Response>
  /** Moves the server clock (Unix seconds). */
  setNow: (sec: number) => void
  close: () => Promise<void>
}

export async function createTestApp(fetchJson: FetchJson, opts: { now?: number; origin?: string } = {}): Promise<TestApp> {
  const testDb = await createTestDb()
  let now = opts.now ?? Math.floor(Date.now() / 1000)
  const origin = opts.origin ?? ORIGIN
  const clock = () => now
  const deps: PoppyDeps = {
    db: testDb.db,
    publicOrigin: origin,
    companyId: origin,
    keys: new AgentKeyResolver(fetchJson, clock),
    delegationCache: new DelegationCache(),
    now: clock,
  }

  const listQuests = withErrors((r: Request) => handleListQuests(r, deps))
  const getQuest = withErrors((r: Request, id: string) => handleGetQuest(r, deps, id))

  const fetch = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname
    if (path === '/.well-known/poppy.json') return handlePoppyJson(request, origin)
    if (path === '/api/v1/openapi.json') return Response.json(buildOpenApi(origin))
    if (path === '/api/v1/quests') return listQuests(request)
    const m = /^\/api\/v1\/quests\/([^/]+)$/.exec(path)
    if (m) return getQuest(request, decodeURIComponent(m[1]))
    return new Response('Not Found', { status: 404 })
  }

  return { deps, testDb, fetch, setNow: (sec) => (now = sec), close: testDb.close }
}
