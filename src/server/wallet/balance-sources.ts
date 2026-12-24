import 'server-only'

import { createPublicClient, fallback, getAddress, http, parseAbi, type Address } from 'viem'
import { z } from 'zod'

import { BASE_SEPOLIA, type ChainConfig } from '../../../config/chains'
import { BADGE_SYMBOL, type TokenConfig } from '../../../config/tokens'

import { createLogger } from '@/server/log'

import type { BalanceSource, SourceAmount } from './balances'

// Where balances come from (design §18.4): Privy for native and ERC-20, our RPC for the badge.

const log = createLogger('wallet')

/** One attempt per call: a slow provider shows as unavailable instead of holding the page. */
export const BALANCE_TIMEOUT_MS = 5_000
const LOW_QUOTA = 0.2

/** Warns when Privy says little of its request quota is left (NFR-OPS-03). */
export function watchPrivyQuota(headers: Headers): void {
  const [limit, remaining] = ['x-ratelimit-limit', 'x-ratelimit-remaining'].map((h) => Number(headers.get(h) ?? NaN))
  if (limit > 0 && remaining < limit * LOW_QUOTA) log.warn('Privy request quota is low', { limit, remaining })
}

const PrivyBalances = z.object({
  balances: z.array(z.object({ chain: z.string(), asset: z.string(), raw_value: z.unknown(), raw_value_decimals: z.unknown() })),
})

class PrivyBalanceError extends Error {
  override name = 'PrivyBalanceError'
  constructor(readonly status: number) {
    super(`Privy answered ${status}`)
  }
}

/**
 * Calls the REST API directly: @privy-io/node 0.43 joins a list as `asset=eth,usdc`, which the
 * balance API refuses with 400 (measured 2026-12-24). It takes the parameter repeated.
 */
export class PrivyBalanceSource implements BalanceSource {
  readonly id = 'privy'

  constructor(
    private readonly cfg: { appId: string; appSecret: string },
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  handles(token: TokenConfig): boolean {
    return token.privyAsset !== null
  }

  // One chain per call: one unsupported asset fails Privy's whole answer.
  async read(wallet: { id: string }, chain: ChainConfig, tokens: readonly TokenConfig[]): Promise<SourceAmount[]> {
    const url = new URL(`https://api.privy.io/v1/wallets/${encodeURIComponent(wallet.id)}/balance`)
    url.searchParams.set('chain', chain.privyName)
    for (const t of tokens) if (t.privyAsset) url.searchParams.append('asset', t.privyAsset)
    const res = await this.fetchFn(url, {
      headers: {
        Authorization: `Basic ${Buffer.from(`${this.cfg.appId}:${this.cfg.appSecret}`).toString('base64')}`,
        'privy-app-id': this.cfg.appId,
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(BALANCE_TIMEOUT_MS),
    })
    watchPrivyQuota(res.headers)
    if (!res.ok) throw new PrivyBalanceError(res.status)
    const { balances } = PrivyBalances.parse(await res.json())
    return tokens.flatMap((t) =>
      balances
        .filter((b) => b.chain === chain.privyName && b.asset === t.privyAsset)
        .map((b) => ({ symbol: t.symbol, raw: b.raw_value, decimals: b.raw_value_decimals })),
    )
  }
}

const BALANCE_OF = parseAbi(['function balanceOf(address owner) view returns (uint256)'])

function evmClient(rpcUrls: readonly string[]) {
  return createPublicClient({ transport: fallback(rpcUrls.map((u) => http(u, { timeout: BALANCE_TIMEOUT_MS, retryCount: 0 })), { retryCount: 0 }) })
}

/** Our badge, read from Base Sepolia itself. */
export class RpcBadgeSource implements BalanceSource {
  readonly id = 'rpc-badge'

  constructor(
    private readonly rpcUrls: readonly string[],
    private readonly badge: string | undefined,
  ) {}

  handles(token: TokenConfig): boolean {
    return token.chain === BASE_SEPOLIA.key && token.symbol === BADGE_SYMBOL
  }

  async read(wallet: { address: string }): Promise<SourceAmount[]> {
    if (!this.badge) throw new Error('BADGE_CONTRACT_ADDRESS is required to read the badge')
    const n = await evmClient(this.rpcUrls).readContract({
      address: getAddress(this.badge),
      abi: BALANCE_OF,
      functionName: 'balanceOf',
      args: [wallet.address as Address],
    })
    return [{ symbol: BADGE_SYMBOL, raw: n.toString(), decimals: 0 }]
  }
}

/**
 * Test mode (WALLET_PROVIDER=fake): fixed amounts, with Base Sepolia's native coin read from Anvil
 * when there is one. A wallet made for a name containing `nobalance` always fails.
 */
export class FakeBalanceSource implements BalanceSource {
  readonly id = 'fake'

  constructor(private readonly anvilRpcUrl?: string) {}

  handles(token: TokenConfig): boolean {
    return token.privyAsset !== null
  }

  async read(wallet: { id: string; address: string }, chain: ChainConfig, tokens: readonly TokenConfig[]): Promise<SourceAmount[]> {
    if (wallet.id.includes('nobalance')) throw new Error('fake balance provider is down')
    const onAnvil = chain.key === BASE_SEPOLIA.key && this.anvilRpcUrl
    const native = onAnvil
      ? (await evmClient([onAnvil]).getBalance({ address: wallet.address as Address })).toString()
      : '12500000000000000'
    return tokens.map((t) => ({ symbol: t.symbol, raw: t.type === 'native' ? native : '2500000', decimals: t.decimals }))
  }
}
