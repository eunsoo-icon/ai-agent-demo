import 'server-only'

import { z } from 'zod'

import { CHAINS, type ChainConfig } from '../../../config/chains'

import { findAccount } from '@/server/accounts/service'
import { ApiError } from '@/server/http/errors'
import { verifyAgentRequest } from '@/server/agents/request'
import type { PoppyDeps } from '@/server/poppy/request'
import type { BalanceService, WalletBalancesResult } from '@/server/wallet/balances'

import { requireScope } from './scope'

// GET /api/v1/wallet/balances (wallet:read) (FR-WAL-06, FR-WAL-07; design §18.3).

const ChainSchema = z.object({
  key: z.string().describe('Chain key. Pass it as `chain` to read one chain.'),
  id: z.number().int().nullable().describe('EVM chain id, or null for a chain that has none.'),
  name: z.string(),
  testnet: z.boolean().describe('True for a test network, whose assets have no monetary value.'),
})

export const WalletBalancesSchema = z
  .object({
    wallet_address: z.string().describe('Your agent-quest wallet, the same address on every listed EVM chain (EIP-55).'),
    balances: z
      .array(
        z.object({
          chain: ChainSchema,
          type: z.enum(['native', 'erc20', 'erc721']),
          symbol: z.string(),
          contract_address: z.string().nullable().describe('Token contract, or null for the native coin.'),
          amount: z.string().describe('Amount in whole units, as a decimal string.'),
          raw_amount: z.string().describe('Amount in the smallest unit, as an integer string.'),
          decimals: z.number().int(),
        }),
      )
      .describe('Every supported asset that could be read, including zero balances.'),
    unavailable: z
      .array(z.object({ chain: ChainSchema, symbols: z.array(z.string()) }))
      .describe('Assets that could not be read right now. This does not mean the balance is zero.'),
    fetched_at: z.string().describe('When the oldest of these balances was read. Up to 15 seconds old.'),
  })
  .meta({ id: 'WalletBalances' })

const chainDto = (c: ChainConfig): z.infer<typeof ChainSchema> => ({ key: c.key, id: c.chainId, name: c.name, testnet: c.testnet })

export interface WalletApiDeps extends PoppyDeps {
  balances: BalanceService
  /** Address of the badge, whose token entry has none. */
  badgeAddress: string | null
}

/** The `chain` parameters in the order of the supported list; all of them when none is given. */
function requestedChains(url: URL): readonly ChainConfig[] {
  const keys = url.searchParams.getAll('chain')
  if (keys.length === 0) return CHAINS
  if (keys.some((k) => !CHAINS.some((c) => c.key === k))) {
    throw new ApiError('invalid_request', `chain must be one of: ${CHAINS.map((c) => c.key).join(', ')}`)
  }
  return CHAINS.filter((c) => keys.includes(c.key))
}

function toDto(walletAddress: string, r: WalletBalancesResult, fetchedAt: number, badge: string | null): z.infer<typeof WalletBalancesSchema> {
  return {
    wallet_address: walletAddress,
    balances: r.balances.map((b) => ({
      chain: chainDto(b.chain),
      type: b.token.type,
      symbol: b.token.symbol,
      contract_address: b.token.type === 'erc721' ? badge : b.token.address,
      amount: b.amount,
      raw_amount: b.raw.toString(),
      decimals: b.token.decimals,
    })),
    unavailable: r.unavailable.map((u) => ({ chain: chainDto(u.chain), symbols: u.symbols })),
    fetched_at: new Date(fetchedAt * 1000).toISOString(),
  }
}

export async function handleWalletBalances(request: Request, deps: WalletApiDeps): Promise<Response> {
  const v = await verifyAgentRequest(request, deps, { requireSession: true })
  const token = requireScope(v, 'wallet:read')
  const chains = requestedChains(new URL(request.url))
  const account = await findAccount(deps.db, token.accountId)
  if (!account) throw new ApiError('invalid_token', 'the access token is expired, revoked, or invalid')
  const result = await deps.balances.read(
    { channel: v.channel, accountId: account.id, walletId: account.walletId, walletAddress: account.walletAddress },
    chains,
  )
  if (result.fetchedAt === null) {
    throw new ApiError('temporarily_unavailable', 'balances cannot be read right now', { retryAfterSec: 10 })
  }
  return Response.json(toDto(account.walletAddress, result, result.fetchedAt, deps.badgeAddress), { headers: { 'Cache-Control': 'no-store' } })
}
