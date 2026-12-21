import { decodeFunctionData, getAddress, keccak256, toHex, type Address } from 'viem'
import { describe, expect, it } from 'vitest'

import { QUESTS } from '../../../config/quests'

import { allowedTargets, BADGE_ABI, contractsFromEnv, DEX_ABI } from '@/server/chain/contracts'
import { SWAP_AMOUNT_IN, TEMPLATES, templateFor, verifyReceipt, type ReceiptLike } from '@/server/chain/templates'

import { badgeMintedLog, FAKE_GAS_PRICE, FAKE_GAS_USED, swapLog, TEST_CONTRACTS, userOpLog } from '../../helpers/chain'

// T-01-a (design §11.1): every template sends only to the allow-list, with value 0, on Base Sepolia.
// verifyReceipt (design §6.5 steps 3-4): only our successful UserOperation and the quest's own
// event, emitted by its contract and naming the wallet, complete a quest.

const WALLET = getAddress('0x1111111111111111111111111111111111111111')
const OTHER = getAddress('0x2222222222222222222222222222222222222222')
const USER_OP = keccak256(toHex('our user op'))

describe('T-01-a template registry', () => {
  it.each(Object.values(TEMPLATES))('$id goes only to the allow-list, value 0x0, chain 84532', (t) => {
    const tx = t.build(TEST_CONTRACTS, { wallet: WALLET })
    expect(allowedTargets(TEST_CONTRACTS)).toContain(tx.to)
    expect(tx.value).toBe('0x0')
    expect(tx.chainId).toBe(84532)
    expect(Object.keys(tx).sort()).toEqual(['chainId', 'data', 'to', 'value'])
  })

  it('builds exactly mint() and demoSwap(1e18), whatever the wallet', () => {
    for (const wallet of [WALLET, OTHER]) {
      const mint = TEMPLATES['badge-mint-v1'].build(TEST_CONTRACTS, { wallet })
      expect(mint.to).toBe(TEST_CONTRACTS.badge)
      expect(decodeFunctionData({ abi: BADGE_ABI, data: mint.data })).toMatchObject({ functionName: 'mint' })
      expect(mint.data).toBe('0x1249c58b') // mint() selector, no arguments
      const swap = TEMPLATES['mock-dex-swap-v1'].build(TEST_CONTRACTS, { wallet })
      expect(swap.to).toBe(TEST_CONTRACTS.mockDex)
      expect(decodeFunctionData({ abi: DEX_ABI, data: swap.data })).toEqual({ functionName: 'demoSwap', args: [SWAP_AMOUNT_IN] })
    }
  })

  it('has a template for every on-chain quest in config/quests.ts and refuses unknown ids', () => {
    for (const q of QUESTS.filter((x) => x.kind === 'onchain')) expect(templateFor(q.template).id).toBe(q.template)
    expect(() => templateFor('transfer-v1')).toThrow(/unknown transaction template/)
    expect(() => templateFor(null)).toThrow()
  })

  it('reads contract addresses from env, checksummed, and requires both', () => {
    const c = contractsFromEnv({
      BADGE_CONTRACT_ADDRESS: TEST_CONTRACTS.badge.toLowerCase(),
      MOCK_DEX_CONTRACT_ADDRESS: TEST_CONTRACTS.mockDex.toLowerCase(),
      ENTRYPOINT_ADDRESS: undefined,
    })
    expect(c).toEqual(TEST_CONTRACTS)
    expect(() => contractsFromEnv({ BADGE_CONTRACT_ADDRESS: undefined, MOCK_DEX_CONTRACT_ADDRESS: TEST_CONTRACTS.mockDex, ENTRYPOINT_ADDRESS: undefined })).toThrow()
  })
})

function receipt(logs: ReceiptLike['logs'], o: Partial<ReceiptLike> = {}): ReceiptLike {
  return {
    status: 'success',
    from: getAddress('0x000000000000000000000000000000000000b0b0'),
    gasUsed: 400_000n,
    effectiveGasPrice: FAKE_GAS_PRICE,
    logs,
    ...o,
  }
}

const mint = TEMPLATES['badge-mint-v1']
const swap = TEMPLATES['mock-dex-swap-v1']
const sponsored = { wallet: WALLET, userOpHash: USER_OP }
const ok = userOpLog({ userOpHash: USER_OP, sender: WALLET, success: true })

describe('verifyReceipt, sponsored UserOperation', () => {
  it('accepts our successful UserOperation with the quest event, and prices our gas only', () => {
    const other = userOpLog({ userOpHash: keccak256(toHex('someone else')), sender: OTHER, success: true, gasUsed: 999_999n })
    const r = receipt([other, ok, badgeMintedLog(TEST_CONTRACTS.badge, WALLET)])
    expect(verifyReceipt(mint, TEST_CONTRACTS, r, sponsored)).toEqual({ ok: true, gasCostWei: FAKE_GAS_USED * FAKE_GAS_PRICE })
  })

  it('refuses when our UserOperation is missing, failed, or sent by another wallet', () => {
    const event = badgeMintedLog(TEST_CONTRACTS.badge, WALLET)
    expect(verifyReceipt(mint, TEST_CONTRACTS, receipt([event]), sponsored)).toEqual({ ok: false, reason: 'user_op_missing' })
    expect(verifyReceipt(mint, TEST_CONTRACTS, receipt([event], { status: 'reverted' }), sponsored)).toEqual({ ok: false, reason: 'reverted' })
    const failed = userOpLog({ userOpHash: USER_OP, sender: WALLET, success: false })
    expect(verifyReceipt(mint, TEST_CONTRACTS, receipt([failed, event]), sponsored)).toEqual({ ok: false, reason: 'user_op_failed' })
    const wrong = userOpLog({ userOpHash: USER_OP, sender: OTHER, success: true })
    expect(verifyReceipt(mint, TEST_CONTRACTS, receipt([wrong, event]), sponsored)).toEqual({ ok: false, reason: 'wrong_sender' })
  })

  it('ignores a UserOperationEvent that the EntryPoint did not emit', () => {
    const forged = userOpLog({ userOpHash: USER_OP, sender: WALLET, success: true, entryPoint: OTHER })
    const r = receipt([forged, badgeMintedLog(TEST_CONTRACTS.badge, WALLET)])
    expect(verifyReceipt(mint, TEST_CONTRACTS, r, sponsored)).toEqual({ ok: false, reason: 'user_op_missing' })
  })

  it('needs the quest event from the quest contract, naming the wallet', () => {
    const fromOther = badgeMintedLog(OTHER as Address, WALLET)
    const toOther = badgeMintedLog(TEST_CONTRACTS.badge, OTHER)
    const swapInstead = swapLog(TEST_CONTRACTS.mockDex, WALLET, SWAP_AMOUNT_IN)
    for (const event of [fromOther, toOther, swapInstead]) {
      expect(verifyReceipt(mint, TEST_CONTRACTS, receipt([ok, event]), sponsored)).toEqual({ ok: false, reason: 'target_event_missing' })
    }
  })

  it('checks the swap amount is the template constant', () => {
    expect(verifyReceipt(swap, TEST_CONTRACTS, receipt([ok, swapLog(TEST_CONTRACTS.mockDex, WALLET, SWAP_AMOUNT_IN)]), sponsored).ok).toBe(true)
    expect(verifyReceipt(swap, TEST_CONTRACTS, receipt([ok, swapLog(TEST_CONTRACTS.mockDex, WALLET, 2n * SWAP_AMOUNT_IN)]), sponsored)).toEqual({
      ok: false,
      reason: 'target_event_missing',
    })
  })
})

describe('verifyReceipt, direct transaction (local test chain only)', () => {
  const direct = { wallet: WALLET, userOpHash: null }
  it('accepts a successful transaction from the wallet and prices the whole transaction', () => {
    const r = receipt([badgeMintedLog(TEST_CONTRACTS.badge, WALLET)], { from: WALLET, gasUsed: 50_000n })
    expect(verifyReceipt(mint, TEST_CONTRACTS, r, direct)).toEqual({ ok: true, gasCostWei: 50_000n * FAKE_GAS_PRICE })
  })

  it('refuses a reverted transaction or one from another sender', () => {
    const event = badgeMintedLog(TEST_CONTRACTS.badge, WALLET)
    expect(verifyReceipt(mint, TEST_CONTRACTS, receipt([event], { from: WALLET, status: 'reverted' }), direct)).toEqual({ ok: false, reason: 'reverted' })
    expect(verifyReceipt(mint, TEST_CONTRACTS, receipt([event], { from: OTHER }), direct)).toEqual({ ok: false, reason: 'wrong_sender' })
  })
})
