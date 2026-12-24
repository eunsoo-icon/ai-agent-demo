// Known tokens, one list for balances now and transfers and swaps later, keyed by (chain, symbol)
// (design §17.3 V-02, §18.2). Being listed means readable, not tradable.

export interface TokenConfig {
  /** ChainConfig.key */
  chain: string
  /** Unique within its chain. */
  symbol: string
  type: 'native' | 'erc20' | 'erc721'
  decimals: number
  /** Null for the native coin, and for our badge, whose address comes from BADGE_CONTRACT_ADDRESS. */
  address: `0x${string}` | null
  /** `asset` value of Privy's balance API, or null when we read it from the chain ourselves. */
  privyAsset: string | null
}

export const BADGE_SYMBOL = 'AQB'

/** Display order within a chain. USDC addresses: Circle's testnet contracts. */
export const TOKENS: readonly TokenConfig[] = [
  { chain: 'base-sepolia', symbol: 'ETH', type: 'native', decimals: 18, address: null, privyAsset: 'eth' },
  { chain: 'base-sepolia', symbol: 'USDC', type: 'erc20', decimals: 6, address: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', privyAsset: 'usdc' },
  // Privy's balance API has no ERC-721 support (measured 2026-12-21).
  { chain: 'base-sepolia', symbol: BADGE_SYMBOL, type: 'erc721', decimals: 0, address: null, privyAsset: null },
  { chain: 'arbitrum-sepolia', symbol: 'ETH', type: 'native', decimals: 18, address: null, privyAsset: 'eth' },
  { chain: 'arbitrum-sepolia', symbol: 'USDC', type: 'erc20', decimals: 6, address: '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d', privyAsset: 'usdc' },
]

export const tokensOn = (chainKey: string): TokenConfig[] => TOKENS.filter((t) => t.chain === chainKey)
