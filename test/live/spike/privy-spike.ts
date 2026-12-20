/**
 * P1 Privy technical spike (design §15 P1-(3), §16.3 U-01..U-08).
 *
 *   pnpm spike:privy setup    create key quorums, signer policy and a test wallet (idempotent)
 *   pnpm spike:privy inspect  read back wallet signers and policy (U-08, T-02-b)
 *   pnpm spike:privy deny     requests outside the policy must be rejected by Privy (T-02-a)
 *   pnpm spike:privy guard    the policy cannot be changed without the owner key (T-02-c)
 *   pnpm spike:privy allow    sponsored mint/swap on Base Sepolia, receipt checks (U-01..U-04)
 *
 * Secrets go to .env.local only and are never printed. Results (ids, statuses, errors) are written
 * to test/live/spike/results/ (gitignored) and summarised on stdout.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

import { APIError, generateP256KeyPair, PrivyClient } from '@privy-io/node'
import {
  createPublicClient,
  decodeEventLog,
  encodeFunctionData,
  getAddress,
  http,
  parseAbi,
  parseAbiItem,
  type Hex,
} from 'viem'
import { baseSepolia } from 'viem/chains'

import { BASE_SEPOLIA_CHAIN_ID, buildSignerPolicy, POLICY_NAME } from '../../../config/privy-policy'

import { loadEnvFile, requireEnv, upsertEnv } from './env-file'

loadEnvFile()

const CAIP2 = `eip155:${BASE_SEPOLIA_CHAIN_ID}`
// Stand-ins until the contracts are deployed. Deny cases do not need real contracts.
const PLACEHOLDER_BADGE = getAddress('0x00000000000000000000000000000000000ba49e')
const PLACEHOLDER_DEX = getAddress('0x00000000000000000000000000000000000d3c5a')
const OTHER_ADDRESS = getAddress('0x000000000000000000000000000000000000dead')

const BADGE_ABI = parseAbi([
  'function mint() returns (uint256)',
  'function transferFrom(address from, address to, uint256 tokenId)',
  'function setApprovalForAll(address operator, bool approved)',
  'event BadgeMinted(address indexed to, uint256 tokenId)',
])
const DEX_ABI = parseAbi([
  'function demoSwap(uint256 amountIn) returns (uint256)',
  'event Swap(address indexed user, uint256 amountIn, uint256 amountOut)',
])
// Same signature in EntryPoint v0.6, v0.7 and v0.8.
const USER_OP_EVENT = parseAbiItem(
  'event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)',
)

type Result = Record<string, unknown>

const privy = new PrivyClient({
  appId: requireEnv('PRIVY_APP_ID'),
  appSecret: requireEnv('PRIVY_APP_SECRET'),
  // No automatic retries: a retried POST without our idempotency key could send twice.
  maxRetries: 0,
})

function addresses() {
  const badge = process.env.BADGE_CONTRACT_ADDRESS
  const mockDex = process.env.MOCK_DEX_CONTRACT_ADDRESS
  const deployed = Boolean(badge && mockDex)
  return {
    deployed,
    badge: deployed ? getAddress(badge!) : PLACEHOLDER_BADGE,
    mockDex: deployed ? getAddress(mockDex!) : PLACEHOLDER_DEX,
  }
}

const signerAuth = () => ({ authorization_private_keys: [requireEnv('PRIVY_AUTHORIZATION_PRIVATE_KEY')] })
const adminAuth = () => ({ authorization_private_keys: [requireEnv('POLICY_ADMIN_PRIVATE_KEY')] })

function describeError(err: unknown): Result {
  if (err instanceof APIError) {
    return { kind: 'api_error', status: err.status, error: err.error, message: err.message }
  }
  return { kind: 'error', message: err instanceof Error ? err.message : String(err) }
}

function isPolicyDenial(err: unknown): boolean {
  if (!(err instanceof APIError)) return false
  return JSON.stringify(err.error ?? err.message).includes('policy_violation')
}

/** Privy simulates before evaluating the policy; a revert there stops the request first. */
function isSimulationRevert(err: unknown): boolean {
  return err instanceof APIError && JSON.stringify(err.error ?? err.message).includes('execution reverted')
}

function classify(err: unknown): string {
  if (isPolicyDenial(err)) return 'denied_by_policy'
  if (isSimulationRevert(err)) return 'blocked_by_contract_revert'
  return 'failed_other'
}

function save(step: string, data: Result) {
  const dir = 'test/live/spike/results'
  mkdirSync(dir, { recursive: true })
  const file = `${dir}/${step}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
  writeFileSync(file, JSON.stringify(data, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2))
  console.info(`[spike] results written to ${file}`)
}

// ---------------------------------------------------------------- setup

async function setup(): Promise<Result> {
  const out: Result = {}
  const addr = addresses()
  out.contracts = addr

  if (!process.env.PRIVY_SIGNER_ID) {
    const kp = await generateP256KeyPair()
    const q = await privy.keyQuorums().create({
      public_keys: [kp.publicKey],
      authorization_threshold: 1,
      display_name: 'agent-quest-signer',
    })
    upsertEnv({ PRIVY_SIGNER_ID: q.id, PRIVY_AUTHORIZATION_PRIVATE_KEY: kp.privateKey })
    out.signerQuorum = { created: q.id }
  } else out.signerQuorum = { existing: process.env.PRIVY_SIGNER_ID }

  if (!process.env.POLICY_ADMIN_QUORUM_ID) {
    const kp = await generateP256KeyPair()
    const q = await privy.keyQuorums().create({
      public_keys: [kp.publicKey],
      authorization_threshold: 1,
      display_name: 'agent-quest-policy-admin',
    })
    upsertEnv({ POLICY_ADMIN_QUORUM_ID: q.id, POLICY_ADMIN_PRIVATE_KEY: kp.privateKey })
    out.adminQuorum = { created: q.id }
  } else out.adminQuorum = { existing: process.env.POLICY_ADMIN_QUORUM_ID }

  const policy = buildSignerPolicy(addr)
  if (!process.env.PRIVY_POLICY_ID) {
    const p = await privy.policies().create({ ...policy, owner_id: requireEnv('POLICY_ADMIN_QUORUM_ID') })
    upsertEnv({ PRIVY_POLICY_ID: p.id })
    out.policy = { created: p.id, rulesFor: addr }
  } else {
    // Re-apply rules so a later deploy replaces the placeholder addresses. Needs the owner key.
    const p = await privy.policies().update(requireEnv('PRIVY_POLICY_ID'), {
      rules: policy.rules,
      authorization_context: adminAuth(),
    })
    out.policy = { updated: p.id, rulesFor: addr }
  }

  if (!process.env.SPIKE_WALLET_ID) {
    // The owner key stands in for the end user, who owns the wallet in production (design §5.2).
    const owner = await generateP256KeyPair()
    const w = await privy.wallets().create({
      chain_type: 'ethereum',
      owner: { public_key: owner.publicKey },
      additional_signers: [{ signer_id: requireEnv('PRIVY_SIGNER_ID'), override_policy_ids: [requireEnv('PRIVY_POLICY_ID')] }],
    })
    upsertEnv({ SPIKE_WALLET_ID: w.id, SPIKE_WALLET_ADDRESS: w.address, SPIKE_OWNER_PRIVATE_KEY: owner.privateKey })
    out.wallet = { created: w.id, address: w.address }
  } else out.wallet = { existing: process.env.SPIKE_WALLET_ID, address: process.env.SPIKE_WALLET_ADDRESS }

  return out
}

// ---------------------------------------------------------------- inspect

function normalizeRules(rules: unknown): unknown {
  // Compare only what we author; Privy adds ids and returns rules in its own order.
  const list = [...(rules as Array<Record<string, unknown>>)].sort((a, b) => String(a.name).localeCompare(String(b.name)))
  return list.map((r) => ({
    name: r.name,
    method: r.method,
    action: r.action,
    conditions: (r.conditions as Array<Record<string, unknown>>).map((c) => ({
      field_source: c.field_source,
      field: c.field,
      operator: c.operator,
      value: c.value,
    })),
  }))
}

async function inspect(): Promise<Result> {
  const wallet = await privy.wallets().get(requireEnv('SPIKE_WALLET_ID'))
  const policy = await privy.policies().get(requireEnv('PRIVY_POLICY_ID'))
  const signerId = requireEnv('PRIVY_SIGNER_ID')
  const policyId = requireEnv('PRIVY_POLICY_ID')
  const ours = wallet.additional_signers?.find((s) => s.signer_id === signerId)
  const expected = buildSignerPolicy(addresses())
  const rulesMatch = JSON.stringify(normalizeRules(policy.rules)) === JSON.stringify(normalizeRules(expected.rules))
  return {
    wallet: {
      owner_id: wallet.owner_id,
      policy_ids: wallet.policy_ids,
      additional_signers: wallet.additional_signers,
    },
    checks: {
      signerAttached: Boolean(ours),
      signerPolicyIsExactlyOurs: JSON.stringify(ours?.override_policy_ids ?? []) === JSON.stringify([policyId]),
      policyOwnerIsAdminQuorum: policy.owner_id === process.env.POLICY_ADMIN_QUORUM_ID,
      policyNameMatches: policy.name === POLICY_NAME,
      remoteRulesMatchConfig: rulesMatch,
    },
    remoteRules: normalizeRules(policy.rules),
  }
}

// ---------------------------------------------------------------- deny

type Attempt = () => Promise<unknown>

async function expectDenied(name: string, attempt: Attempt): Promise<Result> {
  try {
    const res = await attempt()
    return { case: name, outcome: 'ALLOWED', response: res }
  } catch (err) {
    return { case: name, outcome: classify(err), ...describeError(err) }
  }
}

async function deny(): Promise<Result> {
  const walletId = requireEnv('SPIKE_WALLET_ID')
  const wallet = getAddress(requireEnv('SPIKE_WALLET_ADDRESS'))
  const { badge, mockDex } = addresses()
  const eth = privy.wallets().ethereum()
  const mintData = encodeFunctionData({ abi: BADGE_ABI, functionName: 'mint' })
  const send = (tx: Record<string, unknown>, caip2 = CAIP2, idempotency_key: string = randomUUID()) =>
    eth.sendTransaction(walletId, {
      caip2,
      // Unsponsored on purpose: this isolates the policy decision from the sponsorship checks Privy
      // runs first. The wallet holds no ETH, so anything the policy wrongly allowed could not land.
      sponsor: false,
      params: { transaction: { chain_id: BASE_SEPOLIA_CHAIN_ID, value: '0x0', ...tx } },
      idempotency_key,
      authorization_context: signerAuth(),
    })

  const repeatKey = randomUUID()
  const cases: Array<[string, Attempt]> = [
    ['to-not-allowlisted', () => send({ to: OTHER_ADDRESS, data: mintData }, CAIP2, repeatKey)],
    ['to-not-allowlisted-same-idempotency-key', () => send({ to: OTHER_ADDRESS, data: mintData }, CAIP2, repeatKey)],
    // Control: inside the policy. Expected to pass the policy and then fail on the empty balance,
    // which tells "allowed by policy" apart from "denied by policy" for the value cases below.
    ['control-in-policy-mint', () => send({ to: badge, data: mintData, value: '0x0' })],
    ['value-above-zero', () => send({ to: badge, data: mintData, value: '0x1' })],
    ['value-1-ether-hex', () => send({ to: badge, data: mintData, value: '0xde0b6b3a7640000' })],
    [
      'other-chain-eth-sepolia',
      () => send({ to: badge, data: mintData, chain_id: 11155111 }, 'eip155:11155111'),
    ],
    [
      'other-function-transferFrom',
      () =>
        send({
          to: badge,
          data: encodeFunctionData({ abi: BADGE_ABI, functionName: 'transferFrom', args: [wallet, OTHER_ADDRESS, 1n] }),
        }),
    ],
    // Simulates fine without owning a badge, so only the policy can stop it (calldata length 68 != 4).
    [
      'other-function-setApprovalForAll',
      () => send({ to: badge, data: encodeFunctionData({ abi: BADGE_ABI, functionName: 'setApprovalForAll', args: [OTHER_ADDRESS, true] }) }),
    ],
    [
      'demoSwap-amount-over-cap',
      () => send({ to: mockDex, data: encodeFunctionData({ abi: DEX_ABI, functionName: 'demoSwap', args: [101n * 10n ** 18n] }) }),
    ],
    ['mint-on-dex-address', () => send({ to: mockDex, data: mintData })],
    ['personal_sign', () => eth.signMessage(walletId, { message: 'agent-quest spike', authorization_context: signerAuth() })],
    [
      'eth_signTypedData_v4',
      () =>
        eth.signTypedData(walletId, {
          params: {
            typed_data: {
              domain: { name: 'agent-quest-spike', version: '1', chainId: BASE_SEPOLIA_CHAIN_ID },
              types: { Ping: [{ name: 'note', type: 'string' }] },
              primary_type: 'Ping',
              message: { note: 'spike' },
            },
          },
          authorization_context: signerAuth(),
        }),
    ],
    [
      'eth_signTransaction',
      () =>
        eth.signTransaction(walletId, {
          params: { transaction: { to: badge, data: mintData, value: '0x0', chain_id: BASE_SEPOLIA_CHAIN_ID } },
          authorization_context: signerAuth(),
        }),
    ],
    [
      'eth_sign7702Authorization',
      () =>
        eth.sign7702Authorization(walletId, {
          params: { contract: OTHER_ADDRESS, chain_id: BASE_SEPOLIA_CHAIN_ID },
          authorization_context: signerAuth(),
        }),
    ],
  ]

  const results: Result[] = []
  for (const [name, attempt] of cases) results.push(await expectDenied(name, attempt))
  const allowed = results.filter((r) => r.outcome === 'ALLOWED').map((r) => r.case)
  const notPolicy = results
    .filter((r) => r.case !== 'control-in-policy-mint' && r.outcome !== 'denied_by_policy')
    .map((r) => r.case)
  const byContract = results.filter((r) => r.outcome === 'blocked_by_contract_revert').map((r) => r.case)
  return { allDeniedByPolicy: notPolicy.length === 0, allowed, notDeniedByPolicy: notPolicy, blockedByContract: byContract, results }
}

// ---------------------------------------------------------------- guard

async function guard(): Promise<Result> {
  const policyId = requireEnv('PRIVY_POLICY_ID')
  const attempt = async (label: string, auth?: { authorization_private_keys: string[] }) => {
    try {
      await privy.policies().update(policyId, { name: POLICY_NAME, ...(auth ? { authorization_context: auth } : {}) })
      return { case: label, outcome: 'updated' }
    } catch (err) {
      return { case: label, outcome: 'rejected', ...describeError(err) }
    }
  }
  const results = [
    await attempt('app-secret-only'),
    await attempt('signer-key', signerAuth()),
    await attempt('owner-key', adminAuth()),
  ]
  const ok =
    results[0].outcome === 'rejected' && results[1].outcome === 'rejected' && results[2].outcome === 'updated'
  return { ownerOnly: ok, results }
}

// ---------------------------------------------------------------- allow

const rpc = createPublicClient({ chain: baseSepolia, transport: http(process.env.RPC_URL || undefined) })

async function waitForHash(transactionId: string): Promise<Result> {
  const deadline = Date.now() + 120_000
  let last: Result = {}
  while (Date.now() < deadline) {
    const t = await privy.transactions().get(transactionId)
    last = t as unknown as Result
    if (t.transaction_hash && ['confirmed', 'finalized', 'execution_reverted', 'failed'].includes(t.status)) return last
    if (['failed', 'execution_reverted', 'provider_error', 'replaced'].includes(t.status)) return last
    await new Promise((r) => setTimeout(r, 3000))
  }
  return { ...last, timedOut: true }
}

async function analyseReceipt(hash: Hex, wallet: string, userOpHash?: string): Promise<Result> {
  const receipt = await rpc.getTransactionReceipt({ hash })
  const tx = await rpc.getTransaction({ hash })
  const userOps: Result[] = []
  const targets: Result[] = []
  for (const log of receipt.logs) {
    try {
      const ev = decodeEventLog({ abi: [USER_OP_EVENT], data: log.data, topics: log.topics })
      userOps.push({ emitter: log.address, ...ev.args })
      continue
    } catch {}
    for (const abi of [BADGE_ABI, DEX_ABI]) {
      try {
        const ev = decodeEventLog({ abi, data: log.data, topics: log.topics })
        targets.push({ emitter: log.address, event: ev.eventName, args: ev.args })
      } catch {}
    }
  }
  const ours = userOps.find((u) => !userOpHash || String(u.userOpHash).toLowerCase() === userOpHash.toLowerCase())
  return {
    receiptStatus: receipt.status,
    blockNumber: receipt.blockNumber,
    outerTx: { from: tx.from, to: tx.to, type: tx.type },
    outerTxSentByWallet: tx.from.toLowerCase() === wallet.toLowerCase(),
    userOperationEvents: userOps,
    entryPointAddress: ours?.emitter ?? null,
    userOpSuccess: ours?.success ?? null,
    userOpSenderIsWallet: ours ? String(ours.sender).toLowerCase() === wallet.toLowerCase() : null,
    actualGasCostWei: ours?.actualGasCost ?? null,
    targetEvents: targets,
    // U-03: who the target contract saw as msg.sender.
    targetSawWalletAsSender: targets.some((t) => {
      const a = t.args as Record<string, unknown>
      return String(a.to ?? a.user ?? '').toLowerCase() === wallet.toLowerCase()
    }),
  }
}

async function allow(): Promise<Result> {
  const addr = addresses()
  if (!addr.deployed) throw new Error('BADGE_CONTRACT_ADDRESS and MOCK_DEX_CONTRACT_ADDRESS must be set (deploy first)')
  const walletId = requireEnv('SPIKE_WALLET_ID')
  const wallet = getAddress(requireEnv('SPIKE_WALLET_ADDRESS'))
  const eth = privy.wallets().ethereum()
  const swapData = encodeFunctionData({ abi: DEX_ABI, functionName: 'demoSwap', args: [10n ** 18n] })

  const cases: Array<[string, Record<string, unknown>]> = [
    ['mint-checksummed-value-0x0', { to: addr.badge, data: encodeFunctionData({ abi: BADGE_ABI, functionName: 'mint' }), value: '0x0' }],
    ['swap-value-omitted', { to: addr.mockDex, data: swapData }],
    ['swap-lowercase-to', { to: addr.mockDex.toLowerCase(), data: swapData, value: '0x0' }],
  ]

  const results: Result[] = []
  for (const [name, tx] of cases) {
    const referenceId = `spike-${name}-${Date.now()}`.slice(0, 64)
    try {
      const res = await eth.sendTransaction(walletId, {
        caip2: CAIP2,
        sponsor: true,
        reference_id: referenceId,
        params: { transaction: { chain_id: BASE_SEPOLIA_CHAIN_ID, ...tx } },
        idempotency_key: randomUUID(),
        authorization_context: signerAuth(),
      })
      const r = res as unknown as Result
      const entry: Result = { case: name, outcome: 'submitted', response: r }
      if (r.transaction_id) {
        const t = await waitForHash(String(r.transaction_id))
        entry.privyTransaction = t
        if (t.transaction_hash) {
          entry.chain = await analyseReceipt(t.transaction_hash as Hex, wallet, (r.user_operation_hash as string) || undefined)
        }
      }
      results.push(entry)
    } catch (err) {
      results.push({ case: name, outcome: classify(err), ...describeError(err) })
    }
  }
  return { wallet, results }
}

// ---------------------------------------------------------------- main

const steps: Record<string, () => Promise<Result>> = { setup, inspect, deny, guard, allow }

async function main() {
  const step = process.argv[2]
  if (!step || !steps[step]) {
    console.error(`usage: pnpm spike:privy <${Object.keys(steps).join('|')}>`)
    process.exit(2)
  }
  const result = await steps[step]()
  save(step, result)
  console.info(JSON.stringify(result, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2))
}

main().catch((err) => {
  console.error('[spike] failed', JSON.stringify(describeError(err)))
  process.exit(1)
})
