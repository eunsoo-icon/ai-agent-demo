// Level 3 flow (design §13.2, §13.4 SC-02): what the fake agent does against a deployment. The CLI
// (test/fake-agent/live.ts) runs it against the public deployment with a loopback callback; the
// level 2 spec (test/e2e/live-runner.spec.ts) runs the same code against the local stack.

import { discover, discoverAuthServer, FakeAgent, readCallback, type TokenSet } from './agent'

export type FetchFn = (request: Request) => Promise<Response>

export interface FlowContext {
  /** Deployment origin, e.g. https://agent-quest.example. */
  origin: string
  agent: FakeAgent
  fetch?: FetchFn
  log?: (message: string) => void
  /** Poppy User ID claim (`sub` of the Session JWT). */
  userId?: string
}

export class FlowError extends Error {}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new FlowError(message)
}

interface QuestSummary {
  id: string
  joinable: boolean
  my_status?: string
  reward_points?: number
}

export interface SignedOutResult {
  companyId: string
  issuer: string
  openapiVersion: string
  quests: QuestSummary[]
}

const json = async (res: Response) => (await res.json()) as Record<string, unknown>

/**
 * Discovery and a signed-out call (spec §3, §3.2, §5). The quest list request carries a Session JWT,
 * so the server fetches the agent's metadata and keys from where they are published.
 */
export async function runSignedOut(ctx: FlowContext): Promise<SignedOutResult> {
  const fetchFn = ctx.fetch ?? ((r: Request) => fetch(r))
  const log = ctx.log ?? (() => {})
  const origin = ctx.origin.replace(/\/$/, '')

  const d = await discover(fetchFn, origin)
  check(d.companyId === origin.toLowerCase(), `company identifier ${d.companyId} is not ${origin}`)
  const as = await discoverAuthServer(fetchFn, d.companyId)
  log(`discovery ok: company ${d.companyId}, issuer ${as.issuer}`)

  const openapiRes = await fetchFn(new Request(d.openapiUrl))
  check(openapiRes.ok, `openapi: HTTP ${openapiRes.status}`)
  const openapi = await json(openapiRes)
  check(typeof openapi.openapi === 'string', 'openapi: not an OpenAPI document')
  const info = openapi.info as { version?: string } | undefined
  log(`openapi ok: ${String(openapi.openapi)}, version ${info?.version ?? '?'}`)

  const sid = `level3-out-${crypto.randomUUID()}`
  const listUrl = `${origin}/api/v1/quests`
  const listRes = await fetchFn(await ctx.agent.request(listUrl, d.companyId, { sid, userId: ctx.userId }))
  check(listRes.status === 200, `signed-out quest list: HTTP ${listRes.status} ${await listRes.clone().text()}`)
  const quests = ((await json(listRes)).quests ?? []) as QuestSummary[]
  check(Array.isArray(quests), 'signed-out quest list: no quests array')
  check(quests.every((q) => q.my_status === undefined), 'signed-out quest list carries my_status')
  log(`signed-out quest list ok: ${quests.length} quest(s)${quests.length ? ` (${quests.map((q) => q.id).join(', ')})` : ''}`)

  // The same request signed by a key the agent never published must be refused.
  const stranger = await FakeAgent.create({ clientId: ctx.agent.clientId })
  const forged = await ctx.agent.request(listUrl, d.companyId, {
    sid,
    userId: ctx.userId,
    signWith: stranger.delegated,
    delegation: await ctx.agent.delegation({ signWith: stranger.root }),
  })
  const forgedRes = await fetchFn(forged)
  const forgedError = forgedRes.status === 400 ? (await json(forgedRes)).error : undefined
  check(forgedError === 'invalid_session', `a delegation signed by an unpublished key got HTTP ${forgedRes.status}, not 400 invalid_session`)
  log('unpublished key refused: 400 invalid_session')

  return { companyId: d.companyId, issuer: as.issuer, openapiVersion: info?.version ?? '', quests }
}

export interface SignedInOptions {
  questId: string
  scopes?: string[]
  /** Loopback redirect URI with the port the callback listener uses (RFC 8252 §7.3). */
  redirectUri: string
  /** Shows the authorize URL to the User and resolves with the URL the browser was sent back to. */
  authorize: (authorizeUrl: string) => Promise<string>
  /** Asked before the join request, which sends a real transaction on a public deployment. */
  confirmJoin?: (quest: QuestSummary) => Promise<boolean>
  pollIntervalMs?: number
  pollTimeoutMs?: number
}

export interface SignedInResult {
  walletAddress: string
  pointsBefore: number
  pointsAfter: number
  participation: Record<string, unknown> | null
  skipped?: 'already_confirmed' | 'declined'
}

const TERMINAL = new Set(['confirmed', 'failed'])

/**
 * Direct Sign-In (spec §4), one quest joined and confirmed, the points checked, then a refresh and
 * revocation: after revoking, the access token is refused with invalid_token.
 */
export async function runSignedIn(ctx: FlowContext, opts: SignedInOptions): Promise<SignedInResult> {
  const fetchFn = ctx.fetch ?? ((r: Request) => fetch(r))
  const log = ctx.log ?? (() => {})
  const origin = ctx.origin.replace(/\/$/, '')
  const agent = ctx.agent
  const scopes = opts.scopes ?? ['quests:read', 'quests:execute', 'profile:read', 'wallet:read']

  const as = await discoverAuthServer(fetchFn, origin.toLowerCase())
  check(as.tokenEndpoint === `${as.issuer}/oauth/token`, `unexpected token endpoint ${as.tokenEndpoint}`)
  check(as.revocationEndpoint === `${as.issuer}/oauth/revoke`, `unexpected revocation endpoint ${as.revocationEndpoint}`)

  const { verifier, challenge } = await FakeAgent.pkce()
  const state = `st-${crypto.randomUUID()}`
  const url = agent.authorizeUrl(as.issuer, { scopes, state, challenge, redirectUri: opts.redirectUri })
  const cb = readCallback(await opts.authorize(url), { issuer: as.issuer, state })
  check('code' in cb, `sign-in failed: ${'error' in cb ? `${cb.error} ${cb.description ?? ''}` : ''}`)

  const tokenRes = await fetchFn(await agent.exchangeCode(as.issuer, cb.code, verifier, { redirectUri: opts.redirectUri }))
  check(tokenRes.status === 200, `token exchange: HTTP ${tokenRes.status} ${await tokenRes.clone().text()}`)
  let tokens = (await tokenRes.json()) as TokenSet
  check(tokens.scope.split(' ').sort().join(' ') === [...scopes].sort().join(' '), `granted scope is "${tokens.scope}"`)
  log(`signed in: scope "${tokens.scope}", access token for ${tokens.expires_in}s`)

  const sid = `level3-in-${crypto.randomUUID()}`
  const call = async (method: 'GET' | 'POST', pathOrUrl: string, accessToken = tokens.access_token) => {
    const target = pathOrUrl.startsWith('http') ? pathOrUrl : `${origin}${pathOrUrl}`
    return fetchFn(await agent.request(target, as.issuer, { method, accessToken, sid, userId: ctx.userId }))
  }
  const getJson = async (path: string) => {
    const res = await call('GET', path)
    check(res.status === 200, `GET ${path}: HTTP ${res.status} ${await res.clone().text()}`)
    return json(res)
  }

  const me = await getJson('/api/v1/me')
  const walletAddress = String(me.wallet_address ?? '')
  check(/^0x[0-9a-fA-F]{40}$/.test(walletAddress), 'GET /me: no wallet address')
  const pointsBefore = Number(me.points_balance)
  log(`me: wallet ${walletAddress}, ${pointsBefore} points`)

  const list = (await getJson('/api/v1/quests')).quests as QuestSummary[]
  const quest = list.find((q) => q.id === opts.questId)
  check(quest, `quest ${opts.questId} is not listed (is it active?)`)

  let participation: Record<string, unknown> | null = null
  let skipped: SignedInResult['skipped']
  if (quest.my_status === 'confirmed') {
    skipped = 'already_confirmed'
    log(`${opts.questId} is already confirmed for this account; not joining again`)
  } else if (opts.confirmJoin && !(await opts.confirmJoin(quest))) {
    skipped = 'declined'
    log('join declined')
  } else {
    check(quest.joinable, `quest ${opts.questId} is not joinable (my_status ${quest.my_status ?? 'none'})`)
    const started = Date.now()
    const joined = await call('POST', `/api/v1/quests/${opts.questId}/participations`)
    check(joined.status === 200 || joined.status === 202, `join: HTTP ${joined.status} ${await joined.clone().text()}`)
    participation = await json(joined)
    log(`join: HTTP ${joined.status}, status ${String(participation.status)}`)
    const location = joined.headers.get('location') ?? `${origin}/api/v1/participations/${String(participation.id)}`
    const deadline = started + (opts.pollTimeoutMs ?? 180_000)
    while (!TERMINAL.has(String(participation.status))) {
      check(Date.now() < deadline, `participation still ${String(participation.status)} after ${opts.pollTimeoutMs ?? 180_000} ms`)
      await new Promise((r) => setTimeout(r, opts.pollIntervalMs ?? 3000))
      const res = await call('GET', location)
      check(res.status === 200, `GET participation: HTTP ${res.status}`)
      participation = await json(res)
      log(`poll: status ${String(participation.status)}`)
    }
    check(participation.status === 'confirmed', `participation ended ${String(participation.status)}: ${JSON.stringify(participation.failure ?? null)}`)
    check(typeof participation.tx_hash === 'string', 'confirmed participation has no tx_hash')
    log(`confirmed in ${Math.round((Date.now() - started) / 1000)}s: tx ${String(participation.explorer_url ?? participation.tx_hash)}, +${String(participation.points_awarded)} points`)
  }

  const after = await getJson('/api/v1/me')
  const pointsAfter = Number(after.points_balance)
  if (participation) {
    check(pointsAfter === pointsBefore + Number(participation.points_awarded), `points went ${pointsBefore} -> ${pointsAfter}, not +${String(participation.points_awarded)}`)
  }
  log(`points: ${pointsBefore} -> ${pointsAfter}`)

  if (scopes.includes('wallet:read')) {
    const wallet = await getJson('/api/v1/wallet/balances')
    check(wallet.wallet_address === walletAddress, 'balances are for another wallet than GET /me')
    const balances = wallet.balances as Array<{ chain: { key: string }; symbol: string; amount: string }>
    check(Array.isArray(balances) && balances.length > 0, 'no balances')
    log(`balances: ${balances.map((b) => `${b.chain.key} ${b.symbol} ${b.amount}`).join(', ')}`)
  }

  // Refresh once, then revoke the sign-in with the refresh token: the access token stops working.
  const refreshed = await fetchFn(await agent.refresh(as.issuer, tokens.refresh_token))
  check(refreshed.status === 200, `refresh: HTTP ${refreshed.status}`)
  tokens = (await refreshed.json()) as TokenSet
  check((await call('GET', '/api/v1/me')).status === 200, 'GET /me with the refreshed token failed')
  const revoked = await fetchFn(await agent.revoke(as.issuer, tokens.refresh_token, 'refresh_token'))
  check(revoked.status === 200, `revoke: HTTP ${revoked.status}`)
  const refused = await call('GET', '/api/v1/me')
  check(refused.status === 401, `after revoking, GET /me got HTTP ${refused.status}`)
  check(refused.headers.get('www-authenticate')?.includes('invalid_token'), 'after revoking, no invalid_token challenge')
  log('refresh and revoke ok: the revoked sign-in gets invalid_token')

  return { walletAddress, pointsBefore, pointsAfter, participation, skipped }
}
