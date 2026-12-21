import 'server-only'

import { getAddress, parseAbi, parseAbiItem, type Address } from 'viem'

import { BASE_SEPOLIA_CHAIN_ID, type Env } from '@/server/config/env'

// The two quest contracts and the ERC-4337 EntryPoint (design §6.2, §6.5). Addresses come from env
// and are checked once when the app builds its dependencies, so a bad deploy fails at boot.

export const BADGE_ABI = parseAbi([
  'function mint() returns (uint256)',
  'event BadgeMinted(address indexed to, uint256 tokenId)',
])

export const DEX_ABI = parseAbi([
  'function demoSwap(uint256 amountIn) returns (uint256)',
  'event Swap(address indexed user, uint256 amountIn, uint256 amountOut)',
])

/** Same signature in EntryPoint v0.6, v0.7 and v0.8. */
export const USER_OP_EVENT = parseAbiItem(
  'event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)',
)

/** EntryPoint v0.7 on Base Sepolia (U-04, P1 확인). */
export const ENTRYPOINT_V07 = getAddress('0x0000000071727De22E5E9d8BAf0edAc6f37da032')

export interface ChainContracts {
  chainId: typeof BASE_SEPOLIA_CHAIN_ID
  badge: Address
  mockDex: Address
  entryPoint: Address
}

/** The allow-list the signer policy also enforces (design §5.3). */
export function allowedTargets(c: ChainContracts): Address[] {
  return [c.badge, c.mockDex]
}

export function contractsFromEnv(env: Pick<Env, 'BADGE_CONTRACT_ADDRESS' | 'MOCK_DEX_CONTRACT_ADDRESS' | 'ENTRYPOINT_ADDRESS'>): ChainContracts {
  if (!env.BADGE_CONTRACT_ADDRESS || !env.MOCK_DEX_CONTRACT_ADDRESS) {
    throw new Error('BADGE_CONTRACT_ADDRESS and MOCK_DEX_CONTRACT_ADDRESS are required for quest execution')
  }
  return {
    chainId: BASE_SEPOLIA_CHAIN_ID,
    badge: getAddress(env.BADGE_CONTRACT_ADDRESS),
    mockDex: getAddress(env.MOCK_DEX_CONTRACT_ADDRESS),
    entryPoint: env.ENTRYPOINT_ADDRESS ? getAddress(env.ENTRYPOINT_ADDRESS) : ENTRYPOINT_V07,
  }
}
