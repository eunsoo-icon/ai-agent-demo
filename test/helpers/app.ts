import { LIMITS } from '../../config/limits'
import type { QuestDefinition } from '../../config/quests'

import { handleLeaderboard } from '@/server/api/leaderboard'
import { handleMe, handleMyPoints, handleSetReferrer } from '@/server/api/me'
import { handleGetParticipation, handleJoinQuest, handleListMyParticipations } from '@/server/api/participations'
import { buildOpenApi } from '@/server/api/openapi'
import { handleGetQuest, handleListQuests } from '@/server/api/quests'
import { handleWalletBalances } from '@/server/api/wallet'
import { FakeIdentityProvider } from '@/server/auth/identity'
import { handleCreateWebSession, handleDeleteWebSession } from '@/server/auth/sessionRoute'
import { createWebSession, readWebSession, type WebSession } from '@/server/auth/webSession'
import type { ExecutionAppDeps } from '@/server/context'
import { ApiError, withErrors } from '@/server/http/errors'
import { handleDeviceCode, handleDeviceRevoke, handleDeviceToken } from '@/server/oauth/device'
import { handleAuthorize } from '@/server/oauth/authorize'
import { withOAuthErrors } from '@/server/oauth/errors'
import { handleRevoke, handleToken } from '@/server/oauth/token'
import { PgAccessTokenStore } from '@/server/oauth/tokens'
import { AgentKeyResolver } from '@/server/poppy/agentKeys'
import { handleAuthorizationServer, handlePoppyJson, handleProtectedResource } from '@/server/poppy/discovery'
import type { FetchJson } from '@/server/poppy/safeFetch'
import { DelegationCache } from '@/server/poppy/session'
import { handleCron } from '@/server/ops/cron'
import { handlePrivyWebhook } from '@/server/ops/webhook'
import { syncQuests } from '@/server/quests/sync'
import { enforce } from '@/server/ratelimit/limiter'
import { BalanceService } from '@/server/wallet/balances'
import { FakeWalletService } from '@/server/wallet/service'

import type { FakeAgent } from '../fake-agent/agent'

import { badgeSource, walletSource, type ScriptedBalanceSource } from './balances'
import { FakeChain, FakeExecutor, TEST_CONTRACTS } from './chain'
import { createTestDb, type TestDb } from './db'

export const ORIGIN = 'https://quest.example'
/** One 32-byte key, version 1 (design §4.5). */
export const TEST_HMAC_KEYS: ReadonlyMap<number, Buffer> = new Map([[1, Buffer.alloc(32, 7)]])
/** svix secrets are `whsec_` + base64 of the key bytes. Test-only value. */
export const TEST_WEBHOOK_SECRET = `whsec_${Buffer.alloc(24, 9).toString('base64')}`
export const TEST_CRON_SECRET = 'test-cron-secret-0123456789abcdef0123456789'

export interface TestApp {
  deps: ExecutionAppDeps
  executor: FakeExecutor
  chain: FakeChain
  /** Balance sources: the wallet provider and the badge read. */
  balanceSources: { wallet: ScriptedBalanceSource; badge: ScriptedBalanceSource }
  /** Times onSignerRefused ran. */
  signerRefusals: () => number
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
  const chain = new FakeChain()
  const executor = new FakeExecutor(chain)
  let refusals = 0
  const balanceSources = { wallet: walletSource(), badge: badgeSource() }
  const deps: ExecutionAppDeps = {
    db: testDb.db,
    publicOrigin: origin,
    companyId: origin,
    keys: new AgentKeyResolver(fetchJson, clock),
    delegationCache: new DelegationCache(),
    tokens: new PgAccessTokenStore(testDb.db),
    identity: new FakeIdentityProvider(),
    wallets: new FakeWalletService(),
    balances: new BalanceService({
      sources: [balanceSources.wallet, balanceSources.badge],
      now: clock,
      limit: (accountId) => enforce(testDb.db, LIMITS.balancesPerAccount, accountId, clock()),
    }),
    badgeAddress: TEST_CONTRACTS.badge,
    hmacKeys: TEST_HMAC_KEYS,
    now: clock,
    executor,
    chain,
    contracts: TEST_CONTRACTS,
    gasEstimateWei: 10n ** 13n,
    // No real waiting: each poll yields once and reconciles again until the time runs out.
    confirmWait: { totalMs: 1_000, intervalMs: 0 },
    sleep: () => new Promise((r) => setTimeout(r, 0)),
    onSignerRefused: async () => {
      refusals++
    },
    webhookSecret: TEST_WEBHOOK_SECRET,
    cronSecret: TEST_CRON_SECRET,
    quorum: null,
  }

  const resourceMetadataUrl = `${origin}/.well-known/oauth-protected-resource`
  const listQuests = withErrors((r: Request) => handleListQuests(r, deps))
  const getQuest = withErrors((r: Request, id: string) => handleGetQuest(r, deps, id))
  const me = withErrors((r: Request) => handleMe(r, deps), { resourceMetadataUrl })
  const myPoints = withErrors((r: Request) => handleMyPoints(r, deps), { resourceMetadataUrl })
  const setReferrer = withErrors((r: Request) => handleSetReferrer(r, deps), { resourceMetadataUrl })
  const balances = withErrors((r: Request) => handleWalletBalances(r, deps), { resourceMetadataUrl })
  const board = withErrors((r: Request) => handleLeaderboard(r, deps), { resourceMetadataUrl })
  const join = withErrors((r: Request, id: string) => handleJoinQuest(r, deps, id), { resourceMetadataUrl })
  const participation = withErrors((r: Request, id: string) => handleGetParticipation(r, deps, id), { resourceMetadataUrl })
  const myParticipations = withErrors((r: Request) => handleListMyParticipations(r, deps), { resourceMetadataUrl })
  const webhook = withErrors((r: Request) => handlePrivyWebhook(r, deps))
  const cron = withErrors((r: Request) => handleCron(r, deps))
  const token = withOAuthErrors((r: Request) => handleToken(r, deps))
  const revoke = withOAuthErrors((r: Request) => handleRevoke(r, deps))
  const deviceCode = withOAuthErrors((r: Request) => handleDeviceCode(r, deps))
  const deviceToken = withOAuthErrors((r: Request) => handleDeviceToken(r, deps))
  const deviceRevoke = withOAuthErrors((r: Request) => handleDeviceRevoke(r, deps))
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
    if (path === '/api/v1/me/points' && method === 'GET') return myPoints(request)
    if (path === '/api/v1/me/referrer' && method === 'PUT') return setReferrer(request)
    if (path === '/api/v1/wallet/balances' && method === 'GET') return balances(request)
    if (path === '/api/v1/leaderboard' && method === 'GET') return board(request)
    if (path === '/api/v1/me/participations' && method === 'GET') return myParticipations(request)
    if (path === '/api/webhooks/privy' && method === 'POST') return webhook(request)
    if (path === '/api/cron/reconcile' && method === 'GET') return cron(request)
    const j = /^\/api\/v1\/quests\/([^/]+)\/participations$/.exec(path)
    if (j && method === 'POST') return join(request, decodeURIComponent(j[1]))
    const pp = /^\/api\/v1\/participations\/([^/]+)$/.exec(path)
    if (pp && method === 'GET') return participation(request, decodeURIComponent(pp[1]))
    if (path === '/oauth/authorize' && method === 'GET') return handleAuthorize(request, deps)
    if (path === '/oauth/token' && method === 'POST') return token(request)
    if (path === '/oauth/revoke' && method === 'POST') return revoke(request)
    if (path === '/api/v1/device/code' && method === 'POST') return deviceCode(request)
    if (path === '/api/v1/device/token' && method === 'POST') return deviceToken(request)
    if (path === '/api/v1/device/revoke' && method === 'POST') return deviceRevoke(request)
    if (path === '/api/web/session' && method === 'POST') return createSession(request)
    if (path === '/api/web/session' && method === 'DELETE') return deleteSession(request)
    const m = /^\/api\/v1\/quests\/([^/]+)$/.exec(path)
    if (m) return getQuest(request, decodeURIComponent(m[1]))
    return new Response('Not Found', { status: 404 })
  }

  const webSignIn = async (name: string): Promise<WebSession> => {
    const identity = FakeIdentityProvider.identityFor(name)
    const t = await createWebSession(testDb.db, { realm: deps.identity.realm, privyUserId: identity.privyUserId, accountId: null }, new Date(now * 1000))
    return (await readWebSession(testDb.db, deps.identity.realm, t, new Date(now * 1000)))!
  }

  return {
    deps,
    executor,
    chain,
    balanceSources,
    signerRefusals: () => refusals,
    testDb,
    fetch,
    setNow: (sec) => (now = sec),
    webSignIn,
    close: testDb.close,
  }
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
