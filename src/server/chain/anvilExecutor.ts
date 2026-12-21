import 'server-only'

import { createTestClient, createWalletClient, http, publicActions, type Address, type Hex } from 'viem'
import { baseSepolia } from 'viem/chains'

import type { ProviderTransaction, SubmitInput, SubmitOutcome, TxExecutor } from './executor'

// Local test chain only (ANVIL_RPC_URL, refused in production by env.ts; design §13.1 level 2).
// Anvil runs with Base Sepolia's chain id; the fake wallet's address is impersonated and sends the
// template transaction itself, so there is no UserOperation and no sponsorship.

export class AnvilExecutor implements TxExecutor {
  readonly sponsored = false

  constructor(private readonly rpcUrl: string) {}

  private clients() {
    const transport = http(this.rpcUrl)
    return {
      test: createTestClient({ chain: baseSepolia, mode: 'anvil', transport }).extend(publicActions),
      wallet: createWalletClient({ chain: baseSepolia, transport }),
    }
  }

  async submit(input: SubmitInput): Promise<SubmitOutcome> {
    const { test, wallet } = this.clients()
    const account: Address = input.wallet
    try {
      await test.impersonateAccount({ address: account })
      await test.setBalance({ address: account, value: 10n ** 18n })
      // Simulate first, like Privy: a revert stops the request before anything is sent.
      await test.call({ account, to: input.tx.to, data: input.tx.data, value: 0n })
    } catch {
      return { kind: 'simulation_failed' }
    }
    const hash = await wallet.sendTransaction({ account, to: input.tx.to, data: input.tx.data, value: 0n, chain: baseSepolia })
    return { kind: 'accepted', transactionId: `anvil:${hash}`, userOpHash: null }
  }

  async getTransaction(transactionId: string): Promise<ProviderTransaction> {
    const hash = transactionId.replace(/^anvil:/, '') as Hex
    const t: ProviderTransaction = { id: transactionId, status: 'broadcasted', hash, userOpHash: null }
    const receipt = await this.clients().test.getTransactionReceipt({ hash }).catch(() => null)
    if (!receipt) return t
    return { ...t, status: receipt.status === 'success' ? 'confirmed' : 'execution_reverted' }
  }

  async findByReference(): Promise<ProviderTransaction | null> {
    return null
  }
}
