import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ARBITRUM_SEPOLIA, BASE_SEPOLIA, CHAINS } from '../../../config/chains'
import { TOKENS, tokensOn } from '../../../config/tokens'
import { BASE_SEPOLIA_CHAIN_ID as POLICY_CHAIN_ID } from '../../../config/privy-policy'

import { BASE_SEPOLIA_CHAIN_ID as ENV_CHAIN_ID } from '@/server/config/env'
import { PrivyBalanceSource, RpcBadgeSource } from '@/server/wallet/balance-sources'
import { BalanceService, type WalletCaller } from '@/server/wallet/balances'

import { badgeSource, walletSource, type ScriptedBalanceSource } from '../../helpers/balances'

// Balance reads (FR-WAL-06, design §18.4, §18.8) and the chain list (FR-WAL-07, §18.2).

const caller = (n = 1): WalletCaller => ({ channel: 'poppy', accountId: `acct-${n}`, walletId: `w-${n}`, walletAddress: `0x${n}` })

let now: number
let wallet: ScriptedBalanceSource
let badge: ScriptedBalanceSource
let limited: string[]
let refuse: boolean
let service: BalanceService

beforeEach(() => {
  now = 1_000
  wallet = walletSource()
  badge = badgeSource()
  limited = []
  refuse = false
  service = new BalanceService({
    sources: [wallet, badge],
    now: () => now,
    limit: async (id) => {
      limited.push(id)
      if (refuse) throw new Error('over the limit')
    },
  })
})

const amounts = (r: Awaited<ReturnType<BalanceService['read']>>) => Object.fromEntries(r.balances.map((b) => [`${b.chain.key}:${b.token.symbol}`, b.amount]))

describe('BalanceService', () => {
  it('reads every token of every chain, zeros included, with one call per source and chain', async () => {
    wallet.amounts.set('base-sepolia:ETH', '12500000000000000')
    badge.amounts.set('base-sepolia:AQB', '1')
    const r = await service.read(caller())
    expect(amounts(r)).toEqual({
      'base-sepolia:ETH': '0.0125',
      'base-sepolia:USDC': '0',
      'base-sepolia:AQB': '1',
      'arbitrum-sepolia:ETH': '0',
      'arbitrum-sepolia:USDC': '0',
    })
    expect(r).toMatchObject({ unavailable: [], fetchedAt: 1_000 })
    expect(wallet.calls.map((c) => c.chain)).toEqual(['base-sepolia', 'arbitrum-sepolia'])
    expect(badge.calls.map((c) => c.chain)).toEqual(['base-sepolia'])
  })

  it('T-07-f: keeps amounts above 2^53 exact', async () => {
    wallet.amounts.set('base-sepolia:ETH', '123456789012345678901234567')
    const eth = (await service.read(caller(), [BASE_SEPOLIA])).balances.find((b) => b.token.symbol === 'ETH')
    expect(eth).toMatchObject({ raw: 123456789012345678901234567n, amount: '123456789.012345678901234567' })
  })

  it('T-07-c: one failing chain or source leaves the others readable', async () => {
    wallet.down.add('base-sepolia')
    badge.amounts.set('base-sepolia:AQB', '2')
    const r = await service.read(caller())
    expect(amounts(r)).toEqual({ 'base-sepolia:AQB': '2', 'arbitrum-sepolia:ETH': '0', 'arbitrum-sepolia:USDC': '0' })
    expect(r.unavailable).toEqual([{ chain: BASE_SEPOLIA, symbols: ['ETH', 'USDC'] }])
  })

  it('T-07-c: reports no time when nothing could be read', async () => {
    for (const c of CHAINS) wallet.down.add(c.key)
    badge.down.add('base-sepolia')
    const r = await service.read(caller())
    expect(r).toMatchObject({ balances: [], fetchedAt: null })
    expect(r.unavailable.map((u) => u.symbols)).toEqual([['ETH', 'USDC', 'AQB'], ['ETH', 'USDC']])
  })

  it.each<[string, (s: ScriptedBalanceSource) => void]>([
    ['a missing asset', (s) => s.omit.add('base-sepolia:USDC')],
    ['other decimals', (s) => s.decimals.set('base-sepolia:USDC', 18)],
    ['a negative amount', (s) => s.amounts.set('base-sepolia:USDC', '-1')],
    ['a fraction', (s) => s.amounts.set('base-sepolia:USDC', '1.5')],
    ['an empty amount', (s) => s.amounts.set('base-sepolia:USDC', '')],
    ['a JSON number', (s) => s.amounts.set('base-sepolia:USDC', 5)],
  ])('T-07-d: %s is unavailable, not zero, and is asked for again', async (_name, breakIt) => {
    breakIt(wallet)
    const r = await service.read(caller(), [BASE_SEPOLIA])
    expect(amounts(r)).toEqual({ 'base-sepolia:ETH': '0', 'base-sepolia:AQB': '0' })
    expect(r.unavailable).toEqual([{ chain: BASE_SEPOLIA, symbols: ['USDC'] }])
    await service.read(caller(), [BASE_SEPOLIA])
    expect(wallet.calls).toHaveLength(2)
    expect(badge.calls).toHaveLength(1)
  })

  it('T-07-e: answers from memory for 15 seconds, then reads again', async () => {
    await service.read(caller(), [ARBITRUM_SEPOLIA])
    wallet.amounts.set('arbitrum-sepolia:USDC', '1000000')
    now += 14
    const cached = await service.read(caller(), [ARBITRUM_SEPOLIA])
    expect(amounts(cached)['arbitrum-sepolia:USDC']).toBe('0')
    expect(cached.fetchedAt).toBe(1_000)
    now += 1
    const again = await service.read(caller(), [ARBITRUM_SEPOLIA])
    expect(amounts(again)['arbitrum-sepolia:USDC']).toBe('1')
    expect(again.fetchedAt).toBe(1_015)
    expect(wallet.calls).toHaveLength(2)
  })

  it('reports the oldest time when values were read at different moments', async () => {
    await service.read(caller(), [ARBITRUM_SEPOLIA])
    now += 10
    expect((await service.read(caller())).fetchedAt).toBe(1_000)
  })

  it('T-07-e: does not remember a failure', async () => {
    wallet.down.add('arbitrum-sepolia')
    await service.read(caller(), [ARBITRUM_SEPOLIA])
    wallet.down.clear()
    expect((await service.read(caller(), [ARBITRUM_SEPOLIA])).unavailable).toEqual([])
  })

  it('counts one refresh per request that calls out, none for a cached or shared one', async () => {
    let release!: () => void
    wallet.hold = new Promise((r) => (release = r))
    const both = Promise.all([service.read(caller()), service.read(caller())])
    release()
    await both
    expect(wallet.calls).toHaveLength(2)
    await service.read(caller())
    expect(limited).toEqual(['acct-1'])
  })

  it('calls nobody when the limit refuses, and recovers afterwards', async () => {
    refuse = true
    await expect(service.read(caller())).rejects.toThrow('over the limit')
    expect(wallet.calls).toHaveLength(0)
    refuse = false
    expect((await service.read(caller())).unavailable).toEqual([])
  })

  it('T-07-b: never mixes two wallets', async () => {
    wallet.amounts.set('arbitrum-sepolia:USDC', '1000000')
    await service.read(caller(1), [ARBITRUM_SEPOLIA])
    wallet.amounts.set('arbitrum-sepolia:USDC', '2000000')
    expect(amounts(await service.read(caller(2), [ARBITRUM_SEPOLIA]))['arbitrum-sepolia:USDC']).toBe('2')
    expect(amounts(await service.read(caller(1), [ARBITRUM_SEPOLIA]))['arbitrum-sepolia:USDC']).toBe('1')
    expect(wallet.calls.map((c) => c.walletId)).toEqual(['w-1', 'w-2'])
  })

  it('a fresh read ignores the stored value and a slower earlier read cannot replace it (V-09)', async () => {
    let release!: () => void
    wallet.hold = new Promise((r) => (release = r))
    const slow = service.read(caller(), [ARBITRUM_SEPOLIA])
    await vi.waitFor(() => expect(wallet.calls).toHaveLength(1))
    wallet.hold = null
    wallet.amounts.set('arbitrum-sepolia:USDC', '3000000')
    expect(amounts(await service.read(caller(), [ARBITRUM_SEPOLIA], { fresh: true }))['arbitrum-sepolia:USDC']).toBe('3')
    release()
    expect(amounts(await slow)['arbitrum-sepolia:USDC']).toBe('0')
    expect(amounts(await service.read(caller(), [ARBITRUM_SEPOLIA]))['arbitrum-sepolia:USDC']).toBe('3')
    wallet.amounts.set('arbitrum-sepolia:USDC', '4000000')
    expect(amounts(await service.read(caller(), [ARBITRUM_SEPOLIA], { fresh: true }))['arbitrum-sepolia:USDC']).toBe('4')
  })
})

describe('PrivyBalanceSource', () => {
  const answer = (headers: Record<string, string> = {}, status = 200) => {
    const requests: Array<{ url: string; init: RequestInit }> = []
    const source = new PrivyBalanceSource({ appId: 'app', appSecret: 'shh' }, async (url, init) => {
      requests.push({ url: String(url), init: init! })
      const balances = [
        { chain: 'base_sepolia', asset: 'usdc', raw_value: '7', raw_value_decimals: 6, display_values: {} },
        { chain: 'base', asset: 'eth', raw_value: '9', raw_value_decimals: 18, display_values: {} },
      ]
      return Response.json(status === 200 ? { balances } : { error: 'x' }, { status, headers })
    })
    return { requests, source }
  }
  const tokens = tokensOn('base-sepolia').filter((t) => t.privyAsset)

  it('asks for one chain with `asset` repeated (Privy refuses a comma list), and ignores other chains', async () => {
    const { requests, source } = answer()
    expect(await source.read({ id: 'w-1' }, BASE_SEPOLIA, tokens)).toEqual([{ symbol: 'USDC', raw: '7', decimals: 6 }])
    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe('https://api.privy.io/v1/wallets/w-1/balance?chain=base_sepolia&asset=eth&asset=usdc')
    expect(requests[0].init.headers).toEqual({ Authorization: `Basic ${btoa('app:shh')}`, 'privy-app-id': 'app' })
    expect(requests[0].init.signal).toBeInstanceOf(AbortSignal)
  })

  it.each([400, 429, 500])('fails on HTTP %i without another try', async (status) => {
    const { requests, source } = answer({}, status)
    await expect(source.read({ id: 'w-1' }, BASE_SEPOLIA, tokens)).rejects.toMatchObject({ status })
    expect(requests).toHaveLength(1)
  })

  it.each([
    ['199', true],
    ['200', false],
    [undefined, false],
  ])('NFR-OPS-03: with %s of 1000 requests left, warns: %s', async (remaining, warns) => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { source } = answer({ 'x-ratelimit-limit': '1000', ...(remaining ? { 'x-ratelimit-remaining': remaining } : {}) })
    await source.read({ id: 'w-1' }, BASE_SEPOLIA, tokens)
    expect(spy.mock.calls.length > 0).toBe(warns)
    spy.mockRestore()
  })

  it('leaves the badge to the RPC source', () => {
    const privy = answer().source
    const rpc = new RpcBadgeSource(['http://127.0.0.1:1'], undefined)
    for (const t of TOKENS) expect([privy.handles(t), rpc.handles(t)].filter(Boolean)).toHaveLength(1)
  })
})

describe('chain and token lists (FR-WAL-07)', () => {
  it('T-07-g: execution is allowed on Base Sepolia only, and the signer constants stay their own', () => {
    expect(CHAINS.filter((c) => c.allowedGrades.length > 0).map((c) => c.key)).toEqual(['base-sepolia'])
    expect(BASE_SEPOLIA.allowedGrades).toEqual([1])
    expect([ENV_CHAIN_ID, POLICY_CHAIN_ID, BASE_SEPOLIA.chainId]).toEqual([84532, 84532, 84532])
  })

  it('lists testnets only, with unique keys and symbols', () => {
    expect(CHAINS.every((c) => c.testnet)).toBe(true)
    expect(new Set(CHAINS.map((c) => c.key)).size).toBe(CHAINS.length)
    const ids = TOKENS.map((t) => `${t.chain}:${t.symbol}`)
    expect(new Set(ids).size).toBe(ids.length)
    for (const t of TOKENS) {
      expect(CHAINS.some((c) => c.key === t.chain)).toBe(true)
      expect(t.address !== null, t.symbol).toBe(t.type === 'erc20')
    }
  })
})
