/**
 * P1 Privy technical spike (design §15 P1-(3), §16.3 U-01..U-08).
 *
 *   pnpm spike:privy setup    create key quorums, signer policy and a test wallet (idempotent)
 *   pnpm spike:privy inspect  read back wallet signers and policy (U-08, T-02-b)
 *   pnpm spike:privy deny     requests outside the policy must be rejected by Privy (T-02-a)
 *   pnpm spike:privy guard    the policy cannot be changed without the owner key (T-02-c)
 *   pnpm spike:privy allow    sponsored mint/swap on Base Sepolia, receipt checks (U-01..U-04)
 *   pnpm spike:privy rotate   staged signer key rotation inside the same key quorum (U-17)
 *   pnpm spike:privy rotate-direct  one-step replacement for a suspected leak (U-17)
 *   pnpm spike:privy idem     idempotency key and reference_id behaviour (U-06)
 *   pnpm spike:privy idem-reject  whether a rejected request takes its reference_id (U-06)
 *   pnpm spike:privy idem-recheck [file]  resend an earlier idem request to probe key retention (U-06)
 *   pnpm spike:privy secret-check  app secret rotation: old and new secrets side by side (U-17)
 *
 * Secrets go to .env.local only and are never printed. Results (ids, statuses, errors) are written
 * to test/live/spike/results/ (gitignored) and summarised on stdout.
 */
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createPrivateKey, createPublicKey, randomUUID } from 'node:crypto'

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

type Auth = { authorization_private_keys: string[] }
const keyAuth = (privateKey: string): Auth => ({ authorization_private_keys: [privateKey] })

/** Sends one sponsored transaction and follows it to the receipt. */
async function sponsoredSend(name: string, tx: Record<string, unknown>, auth: Auth = signerAuth()): Promise<Result> {
  const walletId = requireEnv('SPIKE_WALLET_ID')
  const wallet = getAddress(requireEnv('SPIKE_WALLET_ADDRESS'))
  try {
    const res = await privy.wallets().ethereum().sendTransaction(walletId, {
      caip2: CAIP2,
      sponsor: true,
      reference_id: `spike-${name}-${Date.now()}`.slice(0, 64),
      params: { transaction: { chain_id: BASE_SEPOLIA_CHAIN_ID, ...tx } },
      idempotency_key: randomUUID(),
      authorization_context: auth,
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
    return entry
  } catch (err) {
    return { case: name, outcome: classify(err), ...describeError(err) }
  }
}

function landed(entry: Result): boolean {
  const t = entry.privyTransaction as Result | undefined
  const c = entry.chain as Result | undefined
  return t?.status === 'confirmed' && c?.userOpSuccess === true && c?.targetSawWalletAsSender === true
}

async function allow(): Promise<Result> {
  const addr = addresses()
  if (!addr.deployed) throw new Error('BADGE_CONTRACT_ADDRESS and MOCK_DEX_CONTRACT_ADDRESS must be set (deploy first)')
  const wallet = getAddress(requireEnv('SPIKE_WALLET_ADDRESS'))
  const swapData = encodeFunctionData({ abi: DEX_ABI, functionName: 'demoSwap', args: [10n ** 18n] })

  const cases: Array<[string, Record<string, unknown>]> = [
    ['mint-checksummed-value-0x0', { to: addr.badge, data: encodeFunctionData({ abi: BADGE_ABI, functionName: 'mint' }), value: '0x0' }],
    ['swap-value-omitted', { to: addr.mockDex, data: swapData }],
    ['swap-lowercase-to', { to: addr.mockDex.toLowerCase(), data: swapData, value: '0x0' }],
  ]

  const results: Result[] = []
  for (const [name, tx] of cases) results.push(await sponsoredSend(name, tx))
  return { wallet, results }
}

// ---------------------------------------------------------------- rotate (U-17)
//
// The signer key quorum id is attached to every user wallet, so a key change must keep the id and
// swap only the public keys inside it (design §12.5).
//   rotate         [old] -> [old, new] (signed by old) -> deploy -> [new] (signed by new)
//   rotate-direct  [old] -> [new] in one step, signed by old (suspected leak)
// The new private key is saved to .env.local before the quorum changes and replaces
// PRIVY_AUTHORIZATION_PRIVATE_KEY only after it has been shown to work, so no step can strand the
// quorum without a key we hold. A run cut short resumes from the quorum's current state.

const NEXT_KEY = 'PRIVY_AUTHORIZATION_PRIVATE_KEY_NEXT'

function publicKeyOf(privateKeyB64: string): string {
  const priv = createPrivateKey({ key: Buffer.from(privateKeyB64, 'base64'), format: 'der', type: 'pkcs8' })
  return createPublicKey(priv).export({ format: 'der', type: 'spki' }).toString('base64')
}

const normalizeKey = (k: string) => k.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')

type QuorumState = 'old-only' | 'both' | 'new-only' | 'unknown'

async function quorumState(oldPub: string, newPub: string | null): Promise<{ state: QuorumState; keyCount: number; threshold: number | null }> {
  const q = await privy.keyQuorums().get(requireEnv('PRIVY_SIGNER_ID'))
  const keys = new Set(q.authorization_keys.map((k) => normalizeKey(k.public_key)))
  const hasOld = keys.has(oldPub)
  const hasNew = newPub !== null && keys.has(newPub)
  let state: QuorumState = 'unknown'
  if (keys.size === 1 && hasOld) state = 'old-only'
  else if (keys.size === 2 && hasOld && hasNew) state = 'both'
  else if (keys.size === 1 && hasNew) state = 'new-only'
  return { state, keyCount: keys.size, threshold: q.authorization_threshold }
}

async function updateQuorum(label: string, body: { public_keys?: string[]; display_name?: string; authorization_threshold?: number }, auth?: Auth): Promise<Result> {
  try {
    const q = await privy.keyQuorums().update(requireEnv('PRIVY_SIGNER_ID'), {
      ...body,
      ...(auth ? { authorization_context: auth } : {}),
    })
    return { case: label, outcome: 'updated', keyCount: q.authorization_keys.length, threshold: q.authorization_threshold }
  } catch (err) {
    return { case: label, outcome: 'rejected', ...describeError(err) }
  }
}

/**
 * Cheap authorization check with no chain traffic: personal_sign is outside the signer policy, so a
 * key Privy accepts gets policy_violation and a key it does not accept gets 401/403.
 */
async function authProbe(label: string, privateKey: string): Promise<Result> {
  try {
    await privy.wallets().ethereum().signMessage(requireEnv('SPIKE_WALLET_ID'), {
      message: 'agent-quest rotate probe',
      authorization_context: keyAuth(privateKey),
    })
    return { case: label, outcome: 'SIGNED' }
  } catch (err) {
    const unauthorized = err instanceof APIError && (err.status === 401 || err.status === 403)
    const outcome = isPolicyDenial(err) ? 'authorized' : unauthorized ? 'unauthorized' : 'failed_other'
    return { case: label, outcome, ...describeError(err) }
  }
}

async function walletSigner(): Promise<Result> {
  const w = await privy.wallets().get(requireEnv('SPIKE_WALLET_ID'))
  const ours = w.additional_signers?.find((s) => s.signer_id === requireEnv('PRIVY_SIGNER_ID'))
  return { attached: Boolean(ours), override_policy_ids: ours?.override_policy_ids ?? null }
}

const settle = () => new Promise((r) => setTimeout(r, 3000))

function swapTx(): Record<string, unknown> {
  const { mockDex } = addresses()
  return { to: mockDex, data: encodeFunctionData({ abi: DEX_ABI, functionName: 'demoSwap', args: [10n ** 18n] }), value: '0x0' }
}

async function nextKey(out: Result): Promise<string> {
  const existing = process.env[NEXT_KEY]
  if (existing) {
    out.nextKey = 'resumed from .env.local'
    return existing
  }
  const kp = await generateP256KeyPair()
  upsertEnv({ [NEXT_KEY]: kp.privateKey })
  out.nextKey = 'generated and saved to .env.local before any quorum change'
  return kp.privateKey
}

function promote(newKey: string) {
  upsertEnv({ PRIVY_AUTHORIZATION_PRIVATE_KEY: newKey, [NEXT_KEY]: '' })
}

async function rotate(): Promise<Result> {
  if (!addresses().deployed) throw new Error('deploy the contracts first')
  const out: Result = { mode: 'staged' }
  const oldKey = requireEnv('PRIVY_AUTHORIZATION_PRIVATE_KEY')
  const newKey = await nextKey(out)
  const oldPub = publicKeyOf(oldKey)
  const newPub = publicKeyOf(newKey)
  const stranger = (await generateP256KeyPair()).privateKey
  const signerBefore = await walletSigner()

  let qs = await quorumState(oldPub, newPub)
  out.initialQuorum = qs
  if (qs.state === 'unknown') throw new Error('signer quorum holds neither the current nor the pending key; refusing to touch it')

  // Only the quorum's own key may change it. Harmless body: display name only.
  out.guards = [
    await updateQuorum('app-secret-only', { display_name: 'agent-quest-signer' }),
    await updateQuorum('stranger-key', { display_name: 'agent-quest-signer' }, keyAuth(stranger)),
    await updateQuorum('policy-admin-key', { display_name: 'agent-quest-signer' }, adminAuth()),
  ]

  if (qs.state === 'old-only') {
    out.before = [await authProbe('old-key', oldKey), await authProbe('stranger-key-control', stranger)]
    out.addNew = await updateQuorum('add-new-signed-by-old', { public_keys: [oldPub, newPub], authorization_threshold: 1 }, keyAuth(oldKey))
    await settle()
    qs = await quorumState(oldPub, newPub)
    out.afterAdd = qs
  }

  if (qs.state === 'both') {
    // Overlap window: the old deployment and the new one both keep working.
    out.overlap = {
      probes: [await authProbe('old-key', oldKey), await authProbe('new-key', newKey), await authProbe('stranger-key-control', stranger)],
      swapOldKey: await sponsoredSend('rotate-overlap-old-key', swapTx(), keyAuth(oldKey)),
      swapNewKey: await sponsoredSend('rotate-overlap-new-key', swapTx(), keyAuth(newKey)),
    }
    out.removeOld = await updateQuorum('remove-old-signed-by-new', { public_keys: [newPub], authorization_threshold: 1 }, keyAuth(newKey))
    await settle()
    qs = await quorumState(oldPub, newPub)
    out.afterRemove = qs
  }

  if (qs.state !== 'new-only') throw new Error(`quorum ended in state ${qs.state}; keys in .env.local left unchanged`)

  const after = {
    probes: [await authProbe('old-key', oldKey), await authProbe('new-key', newKey)],
    swapNewKey: await sponsoredSend('rotate-after-new-key', swapTx(), keyAuth(newKey)),
    swapOldKey: await sponsoredSend('rotate-after-old-key', swapTx(), keyAuth(oldKey)),
  }
  out.after = after
  const signerAfter = await walletSigner()

  const overlap = out.overlap as { probes: Result[]; swapOldKey: Result; swapNewKey: Result } | undefined
  const guards = out.guards as Result[]
  const checks = {
    guardsRejectNonMembers: guards.every((g) => g.outcome === 'rejected'),
    overlapBothKeysWork: overlap
      ? overlap.probes[0].outcome === 'authorized' && overlap.probes[1].outcome === 'authorized' && landed(overlap.swapOldKey) && landed(overlap.swapNewKey)
      : 'not observed (resumed after the overlap)',
    controlStrangerRejected: overlap ? overlap.probes[2].outcome === 'unauthorized' : 'not observed',
    oldKeyRejectedAfter: after.probes[0].outcome === 'unauthorized' && after.swapOldKey.outcome !== 'submitted',
    newKeyWorksAfter: after.probes[1].outcome === 'authorized' && landed(after.swapNewKey),
    walletSignerUnchanged: JSON.stringify(signerBefore) === JSON.stringify(signerAfter) && signerAfter.attached === true,
  }
  out.checks = checks
  out.walletSigner = { before: signerBefore, after: signerAfter }

  if (checks.newKeyWorksAfter) {
    promote(newKey)
    out.promoted = true
  } else out.promoted = false
  return out
}

async function rotateDirect(): Promise<Result> {
  if (!addresses().deployed) throw new Error('deploy the contracts first')
  if (process.env[NEXT_KEY]) throw new Error(`${NEXT_KEY} is pending; finish "rotate" first`)
  const out: Result = { mode: 'direct' }
  const oldKey = requireEnv('PRIVY_AUTHORIZATION_PRIVATE_KEY')
  const newKey = await nextKey(out)
  const oldPub = publicKeyOf(oldKey)
  const newPub = publicKeyOf(newKey)
  const signerBefore = await walletSigner()

  out.initialQuorum = await quorumState(oldPub, newPub)
  if ((out.initialQuorum as { state: QuorumState }).state !== 'old-only') throw new Error('expected the quorum to hold only the current key')

  // The (possibly leaked) old key removes itself in the same request that adds the new one.
  out.replace = await updateQuorum('replace-signed-by-old', { public_keys: [newPub], authorization_threshold: 1 }, keyAuth(oldKey))
  await settle()
  const qs = await quorumState(oldPub, newPub)
  out.afterReplace = qs
  if (qs.state !== 'new-only') throw new Error(`quorum ended in state ${qs.state}; keys in .env.local left unchanged`)

  const after = {
    probes: [await authProbe('old-key', oldKey), await authProbe('new-key', newKey)],
    swapNewKey: await sponsoredSend('rotate-direct-new-key', swapTx(), keyAuth(newKey)),
  }
  out.after = after
  const signerAfter = await walletSigner()
  const checks = {
    oldKeyRejectedAfter: after.probes[0].outcome === 'unauthorized',
    newKeyWorksAfter: after.probes[1].outcome === 'authorized' && landed(after.swapNewKey),
    walletSignerUnchanged: JSON.stringify(signerBefore) === JSON.stringify(signerAfter) && signerAfter.attached === true,
  }
  out.checks = checks
  if (checks.newKeyWorksAfter) {
    promote(newKey)
    out.promoted = true
  } else out.promoted = false
  return out
}

// ---------------------------------------------------------------- idem (U-06)
//
// Design §6.5 retries a stuck submission like this: look the transaction up by reference_id
// (= participation id); if absent, resubmit with a new idempotency key and the same reference_id.
// This step checks each assumption that plan rests on.

const PRIVY_API = process.env.PRIVY_API_BASE_URL || 'https://api.privy.io'

/** GET /v1/transactions?reference_id= (not in the Node SDK; app-secret Basic auth). */
async function listByReference(referenceId: string): Promise<Result> {
  const appId = requireEnv('PRIVY_APP_ID')
  const basic = Buffer.from(`${appId}:${requireEnv('PRIVY_APP_SECRET')}`).toString('base64')
  const res = await fetch(`${PRIVY_API}/v1/transactions?reference_id=${encodeURIComponent(referenceId)}`, {
    headers: { 'privy-app-id': appId, authorization: `Basic ${basic}` },
  })
  const body = (await res.json().catch(() => null)) as Result | null
  const list = (Array.isArray(body?.transactions) ? body.transactions : Array.isArray(body?.data) ? body.data : []) as Result[]
  return {
    httpStatus: res.status,
    count: list.length,
    transactions: list.map((t) => ({ id: t.id, status: t.status, reference_id: t.reference_id, transaction_hash: t.transaction_hash })),
    ...(res.ok ? {} : { body }),
  }
}

function swapAmountTx(amountWhole: bigint): Record<string, unknown> {
  const { mockDex } = addresses()
  return { to: mockDex, data: encodeFunctionData({ abi: DEX_ABI, functionName: 'demoSwap', args: [amountWhole * 10n ** 18n] }), value: '0x0' }
}

async function rawSend(tx: Record<string, unknown>, idempotencyKey: string, referenceId: string): Promise<Result> {
  const t0 = Date.now()
  try {
    const res = (await privy.wallets().ethereum().sendTransaction(requireEnv('SPIKE_WALLET_ID'), {
      caip2: CAIP2,
      sponsor: true,
      reference_id: referenceId,
      params: { transaction: { chain_id: BASE_SEPOLIA_CHAIN_ID, ...tx } },
      idempotency_key: idempotencyKey,
      authorization_context: signerAuth(),
    })) as unknown as Result
    return { outcome: 'accepted', ms: Date.now() - t0, transaction_id: res.transaction_id, response: res }
  } catch (err) {
    return { outcome: classify(err), ms: Date.now() - t0, ...describeError(err) }
  }
}

async function idem(): Promise<Result> {
  if (!addresses().deployed) throw new Error('deploy the contracts first')
  const run = Date.now().toString(36)
  const key1 = randomUUID()
  const ref1 = `spike-idem-${run}`
  const out: Result = { key1, ref1, body1: 'demoSwap(1e18)' }

  out.lookupUnknownReference = await listByReference(`spike-idem-absent-${run}`)

  const first = await rawSend(swapAmountTx(1n), key1, ref1)
  out.first = first
  // How soon a crashed caller could find the submission again.
  out.lookupRightAfterFirst = await listByReference(ref1)

  out.sameKeySameBody = await rawSend(swapAmountTx(1n), key1, ref1)
  out.sameKeyDifferentBody = await rawSend(swapAmountTx(2n), key1, ref1)
  out.newKeySameReference = await rawSend(swapAmountTx(1n), randomUUID(), ref1)

  if (first.transaction_id) out.firstFinal = await waitForHash(String(first.transaction_id))
  const second = out.newKeySameReference as Result
  if (second.transaction_id && second.transaction_id !== first.transaction_id) {
    out.newKeySameReferenceFinal = await waitForHash(String(second.transaction_id))
  }
  out.lookupAfterAll = await listByReference(ref1)

  const id1 = first.transaction_id
  const same = out.sameKeySameBody as Result
  const diff = out.sameKeyDifferentBody as Result
  const after = out.lookupAfterAll as Result
  out.checks = {
    unknownReferenceIsEmpty: (out.lookupUnknownReference as Result).httpStatus === 200 && (out.lookupUnknownReference as Result).count === 0,
    referenceLookupFindsFirstImmediately: ((out.lookupRightAfterFirst as Result).transactions as Result[]).some((t) => t.id === id1),
    sameKeySameBodyReplaysSameTransaction: same.outcome === 'accepted' && same.transaction_id === id1,
    sameKeyDifferentBody: diff.outcome === 'accepted' ? (diff.transaction_id === id1 ? 'replayed first response (body ignored)' : 'NEW transaction') : `rejected ${String(diff.status)}`,
    newKeySameReference: second.outcome === 'accepted' ? (second.transaction_id === id1 ? 'returned first transaction' : 'NEW transaction (reference_id not unique)') : `rejected ${String(second.status)}`,
    transactionsUnderReference: after.count,
  }
  return out
}

/** Does a request Privy rejects still take its reference_id? */
async function idemReject(): Promise<Result> {
  if (!addresses().deployed) throw new Error('deploy the contracts first')
  const { badge } = addresses()
  const run = Date.now().toString(36)
  const cases: Array<[string, Record<string, unknown>]> = [
    // Simulates fine, so the policy decides (calldata length rule).
    ['policy-violation', { to: badge, data: encodeFunctionData({ abi: BADGE_ABI, functionName: 'setApprovalForAll', args: [OTHER_ADDRESS, true] }), value: '0x0' }],
    // Reverts in simulation before the policy runs.
    ['simulation-revert', swapAmountTx(101n)],
  ]
  const results: Result[] = []
  for (const [name, badTx] of cases) {
    const ref = `spike-idem-${name}-${run}`
    const rejected = await rawSend(badTx, randomUUID(), ref)
    const lookup = await listByReference(ref)
    const reuse = await rawSend(swapAmountTx(1n), randomUUID(), ref)
    if (reuse.transaction_id) reuse.final = await waitForHash(String(reuse.transaction_id))
    results.push({
      case: name,
      ref,
      rejected,
      lookupAfterReject: lookup,
      validRequestSameReference: reuse,
      referenceConsumedByRejection: reuse.outcome !== 'accepted',
    })
  }
  return { results }
}

/** Re-send the first request of an earlier `idem` run with its idempotency key, to see whether Privy still remembers it. */
async function idemRecheck(): Promise<Result> {
  const dir = 'test/live/spike/results'
  const file = process.argv[3] ?? readdirSync(dir).filter((f) => f.startsWith('idem-2')).sort().map((f) => `${dir}/${f}`).pop()
  if (!file) throw new Error('no idem result to recheck')
  const prior = JSON.parse(readFileSync(file, 'utf8')) as { key1: string; ref1: string; first: Result }
  const ageMinutes = Math.round((Date.now() - statSync(file).mtimeMs) / 60000)
  const again = await rawSend(swapAmountTx(1n), prior.key1, prior.ref1)
  return {
    priorFile: file,
    ageMinutes,
    priorTransactionId: prior.first.transaction_id,
    again,
    keyStillRetained: again.outcome === 'accepted' && again.transaction_id === prior.first.transaction_id,
    lookup: await listByReference(prior.ref1),
  }
}

// ---------------------------------------------------------------- secret-check (U-17, app secret)
//
// Staged app secret rotation: add a second secret in the dashboard and put it in .env.local as
// PRIVY_APP_SECRET_NEXT, run this (both should work), delete the old secret in the dashboard, run
// this again (old 401, new works). On that second run the new secret replaces PRIVY_APP_SECRET.

const NEXT_SECRET = 'PRIVY_APP_SECRET_NEXT'

async function probeSecret(label: string, secret: string): Promise<Result> {
  const client = new PrivyClient({ appId: requireEnv('PRIVY_APP_ID'), appSecret: secret, maxRetries: 0 })
  try {
    // Read-only call.
    const w = await client.wallets().get(requireEnv('SPIKE_WALLET_ID'))
    return { case: label, outcome: 'ok', walletMatches: w.id === process.env.SPIKE_WALLET_ID }
  } catch (err) {
    const unauthorized = err instanceof APIError && (err.status === 401 || err.status === 403)
    return { case: label, outcome: unauthorized ? 'unauthorized' : 'failed_other', ...describeError(err) }
  }
}

async function secretCheck(): Promise<Result> {
  const current = requireEnv('PRIVY_APP_SECRET')
  const next = process.env[NEXT_SECRET]
  const probes = [await probeSecret('current', current)]
  if (next) probes.push(await probeSecret('next', next))
  const [cur, nxt] = probes
  let phase: string
  let promoted = false
  if (!next) phase = cur.outcome === 'ok' ? 'single secret works' : 'current secret fails'
  else if (cur.outcome === 'ok' && nxt.outcome === 'ok') phase = 'overlap: both secrets work (delete the old one in the dashboard, then run again)'
  else if (cur.outcome === 'unauthorized' && nxt.outcome === 'ok') {
    // The old secret is dead, so there is nothing left to keep it for.
    upsertEnv({ PRIVY_APP_SECRET: next, [NEXT_SECRET]: '' })
    promoted = true
    phase = 'old secret revoked, new secret promoted'
  } else phase = 'unexpected'
  return { phase, promoted, probes }
}

// ---------------------------------------------------------------- main

const steps: Record<string, () => Promise<Result>> = {
  setup,
  inspect,
  deny,
  guard,
  allow,
  rotate,
  'rotate-direct': rotateDirect,
  idem,
  'idem-reject': idemReject,
  'idem-recheck': idemRecheck,
  'secret-check': secretCheck,
}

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
