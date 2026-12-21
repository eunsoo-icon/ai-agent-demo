import 'server-only'

import { createPublicClient, fallback, http, TransactionReceiptNotFoundError, type Hex, type PublicClient } from 'viem'
import { baseSepolia } from 'viem/chains'

import { ProviderUnavailableError } from './executor'
import type { ReceiptLike } from './templates'

// Reads receipts straight from the chain: Privy's status alone never completes a quest (K-07,
// design §6.5 step 2).

export interface ChainReader {
  /** The mined receipt, or null while the transaction is not mined yet. */
  getReceipt(hash: Hex): Promise<ReceiptLike | null>
}

export class RpcChainReader implements ChainReader {
  private readonly client: PublicClient

  constructor(rpcUrls: string[]) {
    this.client = createPublicClient({
      chain: baseSepolia,
      transport: fallback(rpcUrls.map((u) => http(u, { timeout: 10_000, retryCount: 1 }))),
    }) as PublicClient
  }

  async getReceipt(hash: Hex): Promise<ReceiptLike | null> {
    try {
      return await this.client.getTransactionReceipt({ hash })
    } catch (err) {
      if (err instanceof TransactionReceiptNotFoundError) return null
      throw new ProviderUnavailableError(`receipt lookup failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}
