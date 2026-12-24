// Supported chains (FR-WAL-07, design §18.2). Reviewed and deployed with the code; there is no admin UI.
// This list never widens what we can sign: the executor and the Privy Wallet policy keep their own
// Base Sepolia constant and do not read it (T-07-g).

export type RiskGrade = 1 | 2 | 3

interface ChainBase {
  /** Identifier in the API and the database (design §17.3 V-01). */
  key: string
  name: string
  testnet: boolean
  /** `chain` value of Privy's balance API. */
  privyName: string
  explorerUrl: string
  defaultRpcUrl: string
  /** Risk grades that may execute here. Empty: read only. */
  allowedGrades: readonly RiskGrade[]
}

export interface EvmChainConfig extends ChainBase {
  networkType: 'evm'
  /** EIP-155 chain id. Only EVM chains have one. */
  chainId: number
}

// Other network types join this union when a phase needs them.
export type ChainConfig = EvmChainConfig

export const BASE_SEPOLIA: ChainConfig = {
  key: 'base-sepolia',
  networkType: 'evm',
  chainId: 84532,
  name: 'Base Sepolia',
  testnet: true,
  privyName: 'base_sepolia',
  explorerUrl: 'https://sepolia.basescan.org',
  defaultRpcUrl: 'https://sepolia.base.org',
  allowedGrades: [1],
}

export const ARBITRUM_SEPOLIA: ChainConfig = {
  key: 'arbitrum-sepolia',
  networkType: 'evm',
  chainId: 421614,
  name: 'Arbitrum Sepolia',
  testnet: true,
  privyName: 'arbitrum_sepolia',
  explorerUrl: 'https://sepolia.arbiscan.io',
  defaultRpcUrl: 'https://sepolia-rollup.arbitrum.io/rpc',
  allowedGrades: [],
}

/** Display order. */
export const CHAINS: readonly ChainConfig[] = [BASE_SEPOLIA, ARBITRUM_SEPOLIA]

/** The chain every quest runs on. */
export const QUEST_CHAIN = BASE_SEPOLIA

export const explorerTxUrl = (chain: ChainConfig, hash: string) => `${chain.explorerUrl}/tx/${hash}`
export const explorerAddressUrl = (chain: ChainConfig, address: string) => `${chain.explorerUrl}/address/${address}`
