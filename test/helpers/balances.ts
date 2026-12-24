import type { ChainConfig } from '../../config/chains'
import type { TokenConfig } from '../../config/tokens'

import type { BalanceSource, SourceAmount } from '@/server/wallet/balances'

/** Balance source a test controls: amounts per `chain:symbol`, `chain` keys that fail, and its calls. */
export class ScriptedBalanceSource implements BalanceSource {
  readonly calls: Array<{ walletId: string; address: string; chain: string }> = []
  readonly amounts = new Map<string, unknown>()
  readonly decimals = new Map<string, unknown>()
  readonly omit = new Set<string>()
  readonly down = new Set<string>()
  /** When set, reads wait for it. */
  hold: Promise<void> | null = null

  constructor(
    readonly id: string,
    readonly handles: (t: TokenConfig) => boolean,
  ) {}

  async read(wallet: { id: string; address: string }, chain: ChainConfig, tokens: readonly TokenConfig[]): Promise<SourceAmount[]> {
    this.calls.push({ walletId: wallet.id, address: wallet.address, chain: chain.key })
    const key = (t: TokenConfig) => `${chain.key}:${t.symbol}`
    const answer = tokens
      .filter((t) => !this.omit.has(key(t)))
      .map((t) => ({
        symbol: t.symbol,
        raw: this.amounts.has(key(t)) ? this.amounts.get(key(t)) : '0',
        decimals: this.decimals.has(key(t)) ? this.decimals.get(key(t)) : t.decimals,
      }))
    await this.hold
    if (this.down.has(chain.key)) throw new Error('source down')
    return answer
  }
}

export const walletSource = () => new ScriptedBalanceSource('wallet', (t) => t.privyAsset !== null)
export const badgeSource = () => new ScriptedBalanceSource('badge', (t) => t.privyAsset === null)
