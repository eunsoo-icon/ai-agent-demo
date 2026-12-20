// Source of truth for the server signer's Privy policy (design §5.3, FR-WAL-03, NFR-SEC-02).
// Deny by default: Privy rejects any method without a rule and any request no ALLOW rule matches.
// `scripts/privy-setup.ts` (P3) and the P1 spike create and compare the remote policy from this.

export const BASE_SEPOLIA_CHAIN_ID = 84532
export const POLICY_NAME = 'agent-quest-signer-v1'
/** demoSwap upper bound, mirrors MockPartnerDex.MAX_AMOUNT_IN (100e18). */
export const MAX_DEMO_SWAP_AMOUNT_IN = '100000000000000000000'

const MINT_ABI = [
  { type: 'function', name: 'mint', inputs: [], outputs: [{ name: 'tokenId', type: 'uint256' }], stateMutability: 'nonpayable' },
] as const

const DEMO_SWAP_ABI = [
  {
    type: 'function',
    name: 'demoSwap',
    inputs: [{ name: 'amountIn', type: 'uint256' }],
    outputs: [{ name: 'amountOut', type: 'uint256' }],
    stateMutability: 'nonpayable',
  },
] as const

export type ConditionOperator = 'eq' | 'gt' | 'gte' | 'lt' | 'lte' | 'in'

export type PolicyCondition =
  | {
      field_source: 'ethereum_transaction'
      field: 'to' | 'value' | 'chain_id' | 'data_byte_length'
      operator: ConditionOperator
      value: string | string[]
    }
  | {
      field_source: 'ethereum_calldata'
      field: string
      operator: ConditionOperator
      value: string | string[]
      abi: typeof DEMO_SWAP_ABI | typeof MINT_ABI
    }

export type PolicyRule = {
  name: string
  method: 'eth_sendTransaction'
  action: 'ALLOW'
  conditions: PolicyCondition[]
}

export type SignerPolicyInput = {
  version: '1.0'
  name: string
  chain_type: 'ethereum'
  rules: PolicyRule[]
}

// `value` note (P1 spike, 2026-12-20): Privy did NOT enforce `value lte "0"` (nor eq "0", eq "0x0",
// lt "1"); requests with value 1 wei and 1 ETH passed the policy. A DENY rule on `value gt "0"` did not
// block them either. The condition stays so it starts working if Privy fixes the evaluator, but we do
// not rely on it: "no asset moves" is enforced by the allowlisted contracts, which have no payable
// function, no owner and no upgrade path, so any call with value reverts (contracts/test, design §5.3).
const onBaseSepolia = (to: string): PolicyCondition[] => [
  { field_source: 'ethereum_transaction', field: 'chain_id', operator: 'eq', value: String(BASE_SEPOLIA_CHAIN_ID) },
  { field_source: 'ethereum_transaction', field: 'to', operator: 'eq', value: to },
  { field_source: 'ethereum_transaction', field: 'value', operator: 'lte', value: '0' },
]

/**
 * Builds the signer policy for the deployed quest contracts. Addresses must be EIP-55 checksummed;
 * Privy compares strings case-sensitively (U-02).
 *
 * Function pinning: Privy has no documented "function name" field, so
 * - mint() is pinned by calldata length 4 (selector only). Every other state-changing Badge function
 *   takes arguments, so their calldata is longer and no rule matches.
 * - demoSwap(amountIn) is pinned by length 36 and by decoding `demoSwap.amountIn` with its ABI.
 */
export function buildSignerPolicy(addresses: { badge: string; mockDex: string }): SignerPolicyInput {
  return {
    version: '1.0',
    name: POLICY_NAME,
    chain_type: 'ethereum',
    rules: [
      {
        name: 'badge-mint-base-sepolia',
        method: 'eth_sendTransaction',
        action: 'ALLOW',
        conditions: [
          ...onBaseSepolia(addresses.badge),
          { field_source: 'ethereum_transaction', field: 'data_byte_length', operator: 'eq', value: '4' },
        ],
      },
      {
        name: 'mock-dex-swap-base-sepolia',
        method: 'eth_sendTransaction',
        action: 'ALLOW',
        conditions: [
          ...onBaseSepolia(addresses.mockDex),
          { field_source: 'ethereum_transaction', field: 'data_byte_length', operator: 'eq', value: '36' },
          {
            field_source: 'ethereum_calldata',
            field: 'demoSwap.amountIn',
            operator: 'lte',
            value: MAX_DEMO_SWAP_AMOUNT_IN,
            abi: DEMO_SWAP_ABI,
          },
        ],
      },
    ],
  }
}

export const ABIS = { mint: MINT_ABI, demoSwap: DEMO_SWAP_ABI }
