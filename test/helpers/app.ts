import type { QuestDefinition } from '../../config/quests'

import { handleMe } from '@/server/api/me'
import { buildOpenApi } from '@/server/api/openapi'
import { handleGetQuest, handleListQuests } from '@/server/api/quests'
import { FakeIdentityProvider } from '@/server/auth/identity'
import { handleCreateWebSession, handleDeleteWebSession } from '@/server/auth/sessionRoute'
import { createWebSession, readWebSession, type WebSession } from '@/server/auth/webSession'
import type { AppDeps } from '@/server/context'
import { ApiError, withErrors } from '@/server/http/errors'
import { handleAuthorize } from '@/server/oauth/authorize'
import { withOAuthErrors } from '@/server/oauth/errors'
import { handleRevoke, handleToken } from '@/server/oauth/token'
import { PgAccessTokenStore } from '@/server/oauth/tokens'
import { AgentKeyResolver } from '@/server/poppy/agentKeys'
import { handleAuthorizationServer, handlePoppyJson, handleProtectedResource } from '@/server/poppy/discovery'
import type { FetchJson } from '@/server/poppy/safeFetch'
import { DelegationCache } from '@/server/poppy/session'
import { syncQuests } from '@/server/quests/sync'
import { FakeWalletService } from '@/server/wallet/service'

import type { FakeAgent } from '../fake-agent/agent'

import { createTestDb, type TestDb } from './db'

export const ORIGIN = 'https://quest.example'
/** One 32-byte key, version 1 (design §4.5). */
export const TEST_HMAC_KEYS: ReadonlyMap<number, Buffer> = new Map([[1, Buffer.alloc(32, 7)]])

export interface TestApp {
  deps: AppDeps
  testDb: TestDb
  /** Routes a Request to the same handler functions the Next route files call. */
  fetch: (request: Request) => Promise<Response>
  /** Moves the server clock (Unix seconds). */
  setNow: (sec: number) => void
  /** A signed-in browser for the test user `name` (fake identity), like POST /api/web/session. */
  webSignIn: (name: string) => Promise<WebSession>
  close: () => Promise<void>
}

export interface TestAppOptions {
  now?: number
  origin?: string
  /** Quest definitions to load into the database first. */
  quests?: QuestDefinition[]
}

export async function createTestApp(fetchJson: FetchJson, opts: TestAppOptions = {}): Promise<TestApp> {
  const testDb = await createTestDb()
  let now = opts.now ?? Math.floor(Date.now() / 1000)
  const origin = opts.origin ?? ORIGIN
  const clock = () => now
  if (opts.quests) await syncQuests(testDb.db, opts.quests, new Date(now * 1000))
  const deps: AppDeps = {
    db: testDb.db,
    publicOrigin: origin,
    companyId: origin,
    keys: new AgentKeyResolver(fetchJson, clock),
    delegationCache: new DelegationCache(),
    tokens: new PgAccessTokenStore(testDb.db),
    identity: new FakeIdentityProvider(),
    wallets: new FakeWalletService(),
    hmacKeys: TEST_HMAC_KEYS,
    now: clock,
  }

  const resourceMetadataUrl = `${origin}/.well-known/oauth-protected-resource`
  const listQuests = withErrors((r: Request) => handleListQuests(r, deps))
  const getQuest = withErrors((r: Request, id: string) => handleGetQuest(r, deps, id))
  const me = withErrors((r: Request) => handleMe(r, deps), { resourceMetadataUrl })
  const token = withOAuthErrors((r: Request) => handleToken(r, deps))
  const revoke = withOAuthErrors((r: Request) => handleRevoke(r, deps))
  const webSession = { db: testDb.db, publicOrigin: origin, identity: deps.identity, now: clock }
  const createSession = withErrors((r: Request) => handleCreateWebSession(r, webSession))
  const deleteSession = withErrors((r: Request) => handleDeleteWebSession(r, webSession))

  const fetch = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname
    const method = request.method
    if (path === '/.well-known/poppy.json') return handlePoppyJson(request, origin)
    if (path === '/.well-known/oauth-protected-resource') return handleProtectedResource(request, origin)
    if (path === '/.well-known/oauth-authorization-server') return handleAuthorizationServer(request, origin)
    if (path === '/api/v1/openapi.json') return Response.json(buildOpenApi(origin))
    if (path === '/api/v1/quests') return listQuests(request)
    if (path === '/api/v1/me') return me(request)
    if (path === '/oauth/authorize' && method === 'GET') return handleAuthorize(request, deps)
    if (path === '/oauth/token' && method === 'POST') return token(request)
    if (path === '/oauth/revoke' && method === 'POST') return revoke(request)
    if (path === '/api/web/session' && method === 'POST') return createSession(request)
    if (path === '/api/web/session' && method === 'DELETE') return deleteSession(request)
    const m = /^\/api\/v1\/quests\/([^/]+)$/.exec(path)
    if (m) return getQuest(request, decodeURIComponent(m[1]))
    return new Response('Not Found', { status: 404 })
  }

  const webSignIn = async (name: string): Promise<WebSession> => {
    const identity = FakeIdentityProvider.identityFor(name)
    const t = await createWebSession(testDb.db, { privyUserId: identity.privyUserId, accountId: null }, new Date(now * 1000))
    return (await readWebSession(testDb.db, t, new Date(now * 1000)))!
  }

  return { deps, testDb, fetch, setNow: (sec) => (now = sec), webSignIn, close: testDb.close }
}

/** Hosts several fake agents' metadata and keys behind one fetch (design §13.2 level 1). */
export function hostAgents(...agents: FakeAgent[]): FetchJson {
  return async (url: string) => {
    const owner = agents.find((a) => new URL(a.clientId).origin === new URL(url).origin)
    // Like safeFetchJson: a fetch failure is an ApiError, never a raw network error.
    if (!owner) throw new ApiError('invalid_session', 'could not fetch client document')
    return owner.fetchJson(url)
  }
}
