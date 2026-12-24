import 'server-only'

import { formatUnits } from 'viem'

import { CHAINS, type ChainConfig } from '../../../config/chains'
import { tokensOn, type TokenConfig } from '../../../config/tokens'

import { createLogger } from '@/server/log'

// Wallet balances across the supported chains (FR-WAL-06, design §18.4). The agent API and the web
// page call the same service. An asset we could not read is reported as unavailable, never as 0.

const log = createLogger('wallet')

export const BALANCE_TTL_SEC = 15
const SWEEP_ABOVE = 1_000

/** Who is asking, whatever the entrance (design §17.3 V-04). The wallet always comes from the account. */
export interface WalletCaller {
  channel: 'poppy' | 'token' | 'web'
  accountId: string
  walletId: string
  walletAddress: string
}

/** One asset as a source reported it. Values are checked here, not trusted. */
export interface SourceAmount {
  symbol: string
  raw: unknown
  decimals: unknown
}

/** Something that reads several assets of one chain with one external call. */
export interface BalanceSource {
  readonly id: string
  handles(token: TokenConfig): boolean
  read(wallet: { id: string; address: string }, chain: ChainConfig, tokens: readonly TokenConfig[]): Promise<SourceAmount[]>
}

export interface TokenBalance {
  chain: ChainConfig
  token: TokenConfig
  raw: bigint
  /** Decimal string in whole units. */
  amount: string
}

export interface WalletBalancesResult {
  balances: TokenBalance[]
  unavailable: Array<{ chain: ChainConfig; symbols: string[] }>
  /** Unix seconds of the oldest value in `balances`, null when nothing could be read. */
  fetchedAt: number | null
}

/** One external call: the tokens of one chain that one source reads. */
interface Unit {
  key: string
  source: BalanceSource
  chain: ChainConfig
  tokens: TokenConfig[]
}

interface UnitResult {
  at: number
  values: ReadonlyMap<string, bigint>
}

export interface BalanceServiceOptions {
  sources: readonly BalanceSource[]
  /** Unix seconds. */
  now: () => number
  /** Counts one refresh for the account; rejects (429) when over the limit. */
  limit: (accountId: string) => Promise<unknown>
}

const RAW_AMOUNT = /^\d+$/

export class BalanceService {
  private readonly cache = new Map<string, UnitResult>()
  private readonly inFlight = new Map<string, Promise<UnitResult>>()

  constructor(private readonly o: BalanceServiceOptions) {}

  /** `fresh` skips stored values, for safety decisions that must not use an old one (V-09). */
  async read(caller: WalletCaller, chains: readonly ChainConfig[] = CHAINS, opts: { fresh?: boolean } = {}): Promise<WalletBalancesResult> {
    const now = this.o.now()
    const units = chains.flatMap((chain) => this.units(caller, chain))
    // Decide and register every call before the first await, so concurrent requests share them.
    let gate: Promise<unknown> | undefined
    const results = await Promise.all(
      units.map(async (unit) => {
        if (!opts.fresh) {
          const stored = this.cache.get(unit.key)
          if (stored && now - stored.at < BALANCE_TTL_SEC) return stored
          const running = this.inFlight.get(unit.key)
          if (running) return running
        }
        gate ??= this.o.limit(caller.accountId)
        return this.start(unit, caller, gate, now)
      }),
    )

    const values = new Map<string, { raw: bigint; at: number }>()
    units.forEach((unit, i) => {
      for (const [symbol, raw] of results[i].values) values.set(`${unit.chain.key}:${symbol}`, { raw, at: results[i].at })
    })

    const out: WalletBalancesResult = { balances: [], unavailable: [], fetchedAt: null }
    for (const chain of chains) {
      const missing: string[] = []
      for (const token of tokensOn(chain.key)) {
        const v = values.get(`${chain.key}:${token.symbol}`)
        if (!v) {
          missing.push(token.symbol)
          continue
        }
        out.balances.push({ chain, token, raw: v.raw, amount: formatUnits(v.raw, token.decimals) })
        out.fetchedAt = Math.min(out.fetchedAt ?? v.at, v.at)
      }
      if (missing.length > 0) out.unavailable.push({ chain, symbols: missing })
    }
    return out
  }

  private units(caller: WalletCaller, chain: ChainConfig): Unit[] {
    const all = tokensOn(chain.key)
    return this.o.sources
      .map((source) => ({ key: `${caller.walletId}|${chain.key}|${source.id}`, source, chain, tokens: all.filter((t) => source.handles(t)) }))
      .filter((u) => u.tokens.length > 0)
  }

  private start(unit: Unit, caller: WalletCaller, gate: Promise<unknown>, at: number): Promise<UnitResult> {
    // Rejects only when the limit refuses; a failed read resolves with the values it could get.
    const run: Promise<UnitResult> = gate
      .then(() => this.load(unit, caller))
      .then((values) => {
        const result = { at, values }
        // Only a complete answer is stored, and never over one that a newer fresh read started.
        if (values.size === unit.tokens.length && this.inFlight.get(unit.key) === run) this.store(unit.key, result)
        return result
      })
      .finally(() => {
        if (this.inFlight.get(unit.key) === run) this.inFlight.delete(unit.key)
      })
    this.inFlight.set(unit.key, run)
    return run
  }

  private async load(unit: Unit, caller: WalletCaller): Promise<Map<string, bigint>> {
    const where = { chain: unit.chain.key, source: unit.source.id, channel: caller.channel }
    const values = new Map<string, bigint>()
    let amounts: SourceAmount[]
    try {
      amounts = await unit.source.read({ id: caller.walletId, address: caller.walletAddress }, unit.chain, unit.tokens)
    } catch (err) {
      const status = (err as { status?: unknown } | null)?.status
      log.warn('balance read failed', { ...where, status: typeof status === 'number' ? status : null, reason: err instanceof Error ? err.name : 'unknown' })
      return values
    }
    for (const token of unit.tokens) {
      const found = amounts.filter((a) => a.symbol === token.symbol)
      const a = found[0]
      if (found.length !== 1 || a.decimals !== token.decimals || typeof a.raw !== 'string' || !RAW_AMOUNT.test(a.raw)) {
        log.error('unexpected balance answer', { ...where, symbol: token.symbol, answers: found.length, decimals: a?.decimals ?? null })
        continue
      }
      values.set(token.symbol, BigInt(a.raw))
    }
    return values
  }

  private store(key: string, result: UnitResult): void {
    if (this.cache.size >= SWEEP_ABOVE) {
      const now = this.o.now()
      for (const [k, v] of this.cache) if (now - v.at >= BALANCE_TTL_SEC) this.cache.delete(k)
    }
    this.cache.set(key, result)
  }
}
