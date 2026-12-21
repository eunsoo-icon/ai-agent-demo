import 'server-only'

import { decodeEventLog, encodeFunctionData, isAddressEqual, type Address, type Hex } from 'viem'

import type { TemplateId } from '../../../config/quests'

import { BADGE_ABI, DEX_ABI, USER_OP_EVENT, type ChainContracts } from './contracts'

// Fixed transaction templates (FR-QST-03, NFR-SEC-01, design §6.2). The only input is the User's
// wallet address; nothing an agent sends, and no quest text, reaches a transaction.

export interface TxRequest {
  to: Address
  data: Hex
  value: '0x0'
  chainId: ChainContracts['chainId']
}

/** The part of a transaction receipt the checks read (viem's TransactionReceipt fits). */
export interface ReceiptLike {
  status: 'success' | 'reverted'
  from: Address
  gasUsed: bigint
  effectiveGasPrice: bigint
  logs: ReadonlyArray<{ address: Address; data: Hex; topics: readonly Hex[] | [] }>
}

export type VerifyFailure = 'reverted' | 'user_op_missing' | 'user_op_failed' | 'wrong_sender' | 'target_event_missing'

export type VerifyResult = { ok: true; gasCostWei: bigint } | { ok: false; reason: VerifyFailure }

export interface TxTemplate {
  id: TemplateId
  build(c: ChainContracts, ctx: { wallet: Address }): TxRequest
  /** The quest's own event, emitted by its contract and naming the wallet (design §6.5 step 4). */
  hasTargetEvent(c: ChainContracts, receipt: ReceiptLike, wallet: Address): boolean
}

/** demoSwap amount, a template constant the agent cannot choose (design §6.2). */
export const SWAP_AMOUNT_IN = 10n ** 18n

function decoded<const A extends typeof BADGE_ABI | typeof DEX_ABI>(abi: A, log: ReceiptLike['logs'][number]) {
  try {
    return decodeEventLog({ abi, data: log.data, topics: log.topics as [Hex, ...Hex[]] })
  } catch {
    return null
  }
}

const badgeMint: TxTemplate = {
  id: 'badge-mint-v1',
  build: (c) => ({ to: c.badge, data: encodeFunctionData({ abi: BADGE_ABI, functionName: 'mint' }), value: '0x0', chainId: c.chainId }),
  hasTargetEvent: (c, receipt, wallet) =>
    receipt.logs.some((log) => {
      if (!isAddressEqual(log.address, c.badge)) return false
      const ev = decoded(BADGE_ABI, log)
      return ev?.eventName === 'BadgeMinted' && isAddressEqual(ev.args.to, wallet)
    }),
}

const mockDexSwap: TxTemplate = {
  id: 'mock-dex-swap-v1',
  build: (c) => ({
    to: c.mockDex,
    data: encodeFunctionData({ abi: DEX_ABI, functionName: 'demoSwap', args: [SWAP_AMOUNT_IN] }),
    value: '0x0',
    chainId: c.chainId,
  }),
  hasTargetEvent: (c, receipt, wallet) =>
    receipt.logs.some((log) => {
      if (!isAddressEqual(log.address, c.mockDex)) return false
      const ev = decoded(DEX_ABI, log)
      return ev?.eventName === 'Swap' && isAddressEqual(ev.args.user, wallet) && ev.args.amountIn === SWAP_AMOUNT_IN
    }),
}

export const TEMPLATES: Readonly<Record<TemplateId, TxTemplate>> = {
  'badge-mint-v1': badgeMint,
  'mock-dex-swap-v1': mockDexSwap,
}

export function templateFor(id: string | null): TxTemplate {
  const t = id ? TEMPLATES[id as TemplateId] : undefined
  if (!t) throw new Error(`unknown transaction template: ${id}`)
  return t
}

export interface VerifyContext {
  wallet: Address
  /**
   * The UserOperation Privy sent for a sponsored execution. null only for a direct transaction,
   * which only the local test chain sends (design §13.1).
   */
  userOpHash: Hex | null
}

/**
 * Whether the receipt proves the quest ran for this wallet (design §6.5 steps 3-4), and its gas
 * cost: our UserOperation's actualGasUsed × the bundle's effectiveGasPrice (design §6.6).
 */
export function verifyReceipt(t: TxTemplate, c: ChainContracts, receipt: ReceiptLike, ctx: VerifyContext): VerifyResult {
  let gasUsed: bigint
  if (ctx.userOpHash) {
    const ours = receipt.logs
      .filter((log) => isAddressEqual(log.address, c.entryPoint))
      .map((log) => {
        try {
          return decodeEventLog({ abi: [USER_OP_EVENT], data: log.data, topics: log.topics as [Hex, ...Hex[]] }).args
        } catch {
          return null
        }
      })
      .find((args) => args !== null && args.userOpHash.toLowerCase() === ctx.userOpHash!.toLowerCase())
    // A bundle can succeed while our UserOperation inside it fails (design §6.5 step 3).
    if (!ours) return { ok: false, reason: receipt.status === 'reverted' ? 'reverted' : 'user_op_missing' }
    if (!ours.success) return { ok: false, reason: 'user_op_failed' }
    if (!isAddressEqual(ours.sender, ctx.wallet)) return { ok: false, reason: 'wrong_sender' }
    gasUsed = ours.actualGasUsed
  } else {
    if (receipt.status !== 'success') return { ok: false, reason: 'reverted' }
    if (!isAddressEqual(receipt.from, ctx.wallet)) return { ok: false, reason: 'wrong_sender' }
    gasUsed = receipt.gasUsed
  }
  if (!t.hasTargetEvent(c, receipt, ctx.wallet)) return { ok: false, reason: 'target_event_missing' }
  return { ok: true, gasCostWei: gasUsed * receipt.effectiveGasPrice }
}
