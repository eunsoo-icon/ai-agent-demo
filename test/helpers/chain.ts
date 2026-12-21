import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  getAddress,
  keccak256,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from 'viem'

import { BADGE_ABI, DEX_ABI, ENTRYPOINT_V07, USER_OP_EVENT, type ChainContracts } from '@/server/chain/contracts'
import type { ProviderTransaction, ProviderTxStatus, SubmitInput, SubmitOutcome, TxExecutor } from '@/server/chain/executor'
import { ProviderUnavailableError } from '@/server/chain/executor'
import type { ChainReader } from '@/server/chain/reader'
import type { ReceiptLike } from '@/server/chain/templates'

// Level-1 stand-ins for Privy and Base Sepolia (design §13.1). Receipts carry real ABI-encoded
// UserOperationEvent and quest events, so verifyReceipt() runs exactly as in production.

export const TEST_CONTRACTS: ChainContracts = {
  chainId: 84532,
  badge: getAddress('0x00000000000000000000000000000000000ba49e'),
  mockDex: getAddress('0x00000000000000000000000000000000000d3c5a'),
  entryPoint: ENTRYPOINT_V07,
}

/** Gas a fake UserOperation uses and the price it pays: 1e14 wei per execution. */
export const FAKE_GAS_USED = 100_000n
export const FAKE_GAS_PRICE = 1_000_000_000n
export const FAKE_GAS_COST = FAKE_GAS_USED * FAKE_GAS_PRICE

type Log = ReceiptLike['logs'][number]

export function userOpLog(o: { userOpHash: Hex; sender: Address; success: boolean; gasUsed?: bigint; entryPoint?: Address }): Log {
  return {
    address: o.entryPoint ?? ENTRYPOINT_V07,
    topics: encodeEventTopics({
      abi: [USER_OP_EVENT],
      eventName: 'UserOperationEvent',
      args: { userOpHash: o.userOpHash, sender: o.sender, paymaster: zeroAddress },
    }) as Hex[],
    data: encodeAbiParameters(
      [{ type: 'uint256' }, { type: 'bool' }, { type: 'uint256' }, { type: 'uint256' }],
      [0n, o.success, 0n, o.gasUsed ?? FAKE_GAS_USED],
    ),
  }
}

export function badgeMintedLog(emitter: Address, to: Address): Log {
  return {
    address: emitter,
    topics: encodeEventTopics({ abi: BADGE_ABI, eventName: 'BadgeMinted', args: { to } }) as Hex[],
    data: encodeAbiParameters([{ type: 'uint256' }], [1n]),
  }
}

export function swapLog(emitter: Address, user: Address, amountIn: bigint): Log {
  return {
    address: emitter,
    topics: encodeEventTopics({ abi: DEX_ABI, eventName: 'Swap', args: { user } }) as Hex[],
    data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [amountIn, amountIn]),
  }
}

/** The quest event a template transaction emits when it runs for `wallet`. */
export function questEventsFor(tx: { to: Address; data: Hex }, wallet: Address): Log[] {
  try {
    const f = decodeFunctionData({ abi: BADGE_ABI, data: tx.data })
    if (f.functionName === 'mint') return [badgeMintedLog(tx.to, wallet)]
  } catch {}
  try {
    const f = decodeFunctionData({ abi: DEX_ABI, data: tx.data })
    if (f.functionName === 'demoSwap') return [swapLog(tx.to, wallet, f.args[0])]
  } catch {}
  return []
}

export class FakeChain implements ChainReader {
  readonly receipts = new Map<Hex, ReceiptLike>()
  unavailable = false

  async getReceipt(hash: Hex): Promise<ReceiptLike | null> {
    if (this.unavailable) throw new ProviderUnavailableError('rpc down')
    return this.receipts.get(hash) ?? null
  }
}

interface FakeTx {
  id: string
  key: string
  input: SubmitInput
  userOpHash: Hex
  hash: Hex | null
  status: ProviderTxStatus
}

/**
 * Privy stand-in. By default it accepts every submission and mines it at once with a receipt that
 * completes the quest. `script` overrides the next submissions' outcomes in order:
 * - any SubmitOutcome kind other than 'accepted' is returned as is (nothing is sent);
 * - 'lost' sends the transaction but answers `unavailable`, like a response lost on the way back.
 * `mineAs` shapes the next receipt.
 */
export class FakeExecutor implements TxExecutor {
  readonly sponsored = true
  readonly submissions: SubmitInput[] = []
  readonly txs: FakeTx[] = []
  script: Array<SubmitOutcome['kind'] | 'lost'> = []
  autoMine = true
  mineAs: 'success' | 'user_op_failed' | 'no_target_event' | 'provider_reverted' = 'success'
  lookupsUnavailable = false

  constructor(
    private readonly chain: FakeChain,
    private readonly contracts: ChainContracts = TEST_CONTRACTS,
  ) {}

  async submit(input: SubmitInput): Promise<SubmitOutcome> {
    this.submissions.push(input)
    const replay = this.txs.find((t) => t.key === input.key)
    // Privy runs a key once and replays its answer (design §6.4).
    if (replay) return { kind: 'accepted', transactionId: replay.id, userOpHash: replay.userOpHash }
    const next = this.script.shift() ?? 'accepted'
    if (next !== 'accepted' && next !== 'lost') return { kind: next } as SubmitOutcome
    const t: FakeTx = {
      id: `ptx-${this.txs.length + 1}`,
      key: input.key,
      input,
      userOpHash: keccak256(toHex(`userop:${input.key}`)),
      hash: null,
      status: 'pending',
    }
    this.txs.push(t)
    if (this.autoMine) this.mine(t.id)
    if (next === 'lost') return { kind: 'unavailable' }
    return { kind: 'accepted', transactionId: t.id, userOpHash: t.userOpHash }
  }

  /** Puts the transaction in a block. */
  mine(id: string): void {
    const t = this.txs.find((x) => x.id === id)
    if (!t) throw new Error(`no fake tx ${id}`)
    t.hash = keccak256(toHex(`tx:${t.id}`))
    const wallet = t.input.wallet
    if (this.mineAs === 'provider_reverted') {
      t.status = 'execution_reverted'
      return
    }
    const logs: Log[] = [userOpLog({ userOpHash: t.userOpHash, sender: wallet, success: this.mineAs !== 'user_op_failed', entryPoint: this.contracts.entryPoint })]
    if (this.mineAs !== 'no_target_event' && this.mineAs !== 'user_op_failed') logs.push(...questEventsFor(t.input.tx, wallet))
    this.chain.receipts.set(t.hash, {
      status: 'success',
      from: getAddress('0x000000000000000000000000000000000000b0b0'),
      gasUsed: 400_000n,
      effectiveGasPrice: FAKE_GAS_PRICE,
      logs,
    })
    t.status = 'confirmed'
  }

  async getTransaction(transactionId: string): Promise<ProviderTransaction> {
    if (this.lookupsUnavailable) throw new ProviderUnavailableError('privy down')
    const t = this.txs.find((x) => x.id === transactionId)
    if (!t) throw new ProviderUnavailableError('unknown transaction')
    return { id: t.id, status: t.status, hash: t.hash, userOpHash: t.userOpHash }
  }

  async findByReference(referenceId: string): Promise<ProviderTransaction | null> {
    if (this.lookupsUnavailable) throw new ProviderUnavailableError('privy down')
    const t = this.txs.find((x) => x.key === referenceId)
    return t ? { id: t.id, status: t.status, hash: t.hash, userOpHash: t.userOpHash } : null
  }
}
