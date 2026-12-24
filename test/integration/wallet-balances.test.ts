import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { CHAINS } from '../../config/chains'
import { LIMITS } from '../../config/limits'

import { accounts } from '@/server/db/schema'
import { approveConsent } from '@/server/oauth/consent'

import { FakeAgent, readCallback, type TokenSet } from '../fake-agent/agent'
import { createTestApp, hostAgents, ORIGIN, type TestApp } from '../helpers/app'
import { TEST_CONTRACTS } from '../helpers/chain'

// GET /api/v1/wallet/balances through the agent API (FR-WAL-06, FR-INT-12; design §18.3, §18.5, §18.8).

const NOW = Math.floor(new Date('2027-02-01T00:00:00Z').getTime() / 1000)
const PATH = '/api/v1/wallet/balances'

let agent: FakeAgent
let app: TestApp
let now: number
let n = 0

beforeEach(async () => {
  now = NOW
  agent = await FakeAgent.create()
  agent.now = () => now
  app = await createTestApp(hostAgents(agent), { now: NOW })
})
afterEach(() => app.close())

async function signIn(name: string, scopes = ['wallet:read']): Promise<TokenSet> {
  const { verifier, challenge } = await FakeAgent.pkce()
  const state = `st-${++n}`
  const res = await app.fetch(new Request(agent.authorizeUrl(ORIGIN, { scopes, state, challenge })))
  const requestId = new URL(res.headers.get('location')!).searchParams.get('request')!
  const location = await approveConsent(app.deps, { requestId, session: await app.webSignIn(name), approvedScopes: scopes, ip: '203.0.113.7', delegationAgreed: true })
  const cb = readCallback(location, { issuer: ORIGIN, state })
  if (!('code' in cb)) throw new Error(cb.error)
  return (await (await app.fetch(await agent.exchangeCode(ORIGIN, cb.code, verifier))).json()) as TokenSet
}

const get = async (accessToken?: string, query = '', userId = 'user-1') =>
  app.fetch(await agent.request(`${ORIGIN}${PATH}${query}`, ORIGIN, { accessToken, sid: `wb-${++n}`, userId }))

describe('GET /wallet/balances', () => {
  it('returns every supported asset with exact strings, and is not cached', async () => {
    app.balanceSources.wallet.amounts.set('base-sepolia:ETH', '12500000000000000')
    app.balanceSources.badge.amounts.set('base-sepolia:AQB', '1')
    const t = await signIn('alice')
    const res = await get(t.access_token)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const [alice] = await app.deps.db.select().from(accounts)
    const base = { key: 'base-sepolia', id: 84532, name: 'Base Sepolia', testnet: true }
    const body = await res.json()
    expect(body).toMatchObject({ wallet_address: alice.walletAddress, unavailable: [], fetched_at: '2027-02-01T00:00:00.000Z' })
    expect(body.balances).toHaveLength(5)
    expect(body.balances[0]).toEqual({ chain: base, type: 'native', symbol: 'ETH', contract_address: null, amount: '0.0125', raw_amount: '12500000000000000', decimals: 18 })
    expect(body.balances[2]).toEqual({ chain: base, type: 'erc721', symbol: 'AQB', contract_address: TEST_CONTRACTS.badge, amount: '1', raw_amount: '1', decimals: 0 })
    expect(app.balanceSources.wallet.calls[0]).toMatchObject({ walletId: alice.walletId, address: alice.walletAddress })
  })

  it('T-07-a: 401 without a token; 403 naming wallet:read for a connection made before the scope existed', async () => {
    const out = await get()
    expect(out.status).toBe(401)
    expect(out.headers.get('www-authenticate')).toContain('scope="wallet:read"')

    const old = await signIn('alice', ['quests:read', 'quests:execute', 'profile:read', 'profile:write'])
    const refused = await get(old.access_token)
    expect(refused.status).toBe(403)
    expect(refused.headers.get('www-authenticate')).toMatch(/error="insufficient_scope", scope="wallet:read"/)
    expect(app.balanceSources.wallet.calls).toHaveLength(0)

    // Signing in again for every scope it needs fixes it (spec §5.4).
    const again = await signIn('alice', ['quests:read', 'profile:read', 'wallet:read'])
    expect((await get(again.access_token)).status).toBe(200)
  })

  it('needs a Poppy Session', async () => {
    const t = await signIn('alice')
    const res = await app.fetch(new Request(`${ORIGIN}${PATH}`, { headers: { authorization: `Bearer ${t.access_token}` } }))
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: 'invalid_session' })
  })

  it('T-07-b: reads only the wallet of the token, whatever the query says', async () => {
    const a = await signIn('alice')
    const b = await signIn('bob')
    const alice = await (await get(a.access_token)).json()
    const bob = await (await get(b.access_token, `?wallet_address=${alice.wallet_address}`, 'user-2')).json()
    expect(bob.wallet_address).not.toBe(alice.wallet_address)
    expect(new Set(app.balanceSources.wallet.calls.map((c) => c.address))).toEqual(new Set([alice.wallet_address, bob.wallet_address]))
    expect(app.balanceSources.wallet.calls).toHaveLength(4)
  })

  it('reads only the chains asked for, and refuses an unknown one', async () => {
    const t = await signIn('alice')
    const one = await (await get(t.access_token, '?chain=arbitrum-sepolia&chain=arbitrum-sepolia')).json()
    expect(one.balances.map((b: { symbol: string }) => b.symbol)).toEqual(['ETH', 'USDC'])
    expect(app.balanceSources.wallet.calls.map((c) => c.chain)).toEqual(['arbitrum-sepolia'])
    for (const q of ['?chain=base', '?chain=', '?chain=84532', '?chain=base-sepolia&chain=nope']) {
      const res = await get(t.access_token, q)
      expect(res.status, q).toBe(400)
      expect(await res.json()).toMatchObject({ error: 'invalid_request', error_description: expect.stringContaining('base-sepolia, arbitrum-sepolia') })
    }
  })

  it('T-07-c: 200 with what could be read, 503 with an integer Retry-After when nothing could', async () => {
    const t = await signIn('alice')
    app.balanceSources.wallet.down.add('arbitrum-sepolia')
    const part = await get(t.access_token)
    expect(part.status).toBe(200)
    expect((await part.json()).unavailable).toEqual([
      { chain: { key: 'arbitrum-sepolia', id: 421614, name: 'Arbitrum Sepolia', testnet: true }, symbols: ['ETH', 'USDC'] },
    ])

    now += 15
    app.setNow(now)
    for (const c of CHAINS) app.balanceSources.wallet.down.add(c.key)
    app.balanceSources.badge.down.add('base-sepolia')
    const none = await get(t.access_token)
    expect(none.status).toBe(503)
    expect(none.headers.get('retry-after')).toBe('10')
    expect(await none.json()).toMatchObject({ error: 'temporarily_unavailable' })
  })

  it('T-07-e: limits reads that call out to 30 a minute per account; cached ones are free', async () => {
    const t = await signIn('alice')
    app.balanceSources.wallet.down.add('arbitrum-sepolia') // a failure is never cached, so each call goes out
    const { limit } = LIMITS.balancesPerAccount
    for (let i = 0; i < limit; i++) expect((await get(t.access_token, '?chain=base-sepolia')).status).toBe(200)
    expect(app.balanceSources.wallet.calls).toHaveLength(1)
    for (let i = 1; i < limit; i++) expect((await get(t.access_token, '?chain=arbitrum-sepolia')).status).toBe(503)
    const over = await get(t.access_token, '?chain=arbitrum-sepolia')
    expect(over.status).toBe(429)
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(app.balanceSources.wallet.calls).toHaveLength(limit)
  })
})
