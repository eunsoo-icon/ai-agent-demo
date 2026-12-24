/**
 * A2-02: does Privy enforce calldata conditions in a wallet policy? (docs/requirements.md, design §17.10)
 *
 *   pnpm spike:policy setup    create test signers, policies and one empty wallet (own keys, own ids)
 *   pnpm spike:policy sign     many conditions through eth_signTransaction: nothing is broadcast
 *   pnpm spike:policy send     the cases that matter through sponsored sends on Base Sepolia
 *   pnpm spike:policy batch    the same through wallet_sendCalls
 *   pnpm spike:policy value    whether `value` conditions hold for sends, on a wallet that never sent
 *   pnpm spike:policy cleanup  detach the signers and delete what setup made
 *
 * The production signer, its policy and user wallets are never touched. Privy simulates a send before it
 * looks at the policy, so every case here would succeed on chain: only the policy can refuse it.
 * State (with the test keys) and results go to test/live/spike/results/ (gitignored).
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

import { APIError, generateP256KeyPair, PrivyClient } from '@privy-io/node'
import { concat, createPublicClient, decodeEventLog, encodeFunctionData, getAddress, http, maxUint256, pad, parseAbi, toFunctionSelector, type Hex } from 'viem'
import { baseSepolia } from 'viem/chains'

import { loadEnvFile, requireEnv } from './env-file'

loadEnvFile()

const CHAIN = 84532
const CAIP2 = `eip155:${CHAIN}`
const DIR = 'test/live/spike/results'
const STATE = `${DIR}/a2-02-state.json`
const USDC = getAddress('0x036CbD53842c5426634e7929541eC2318f3dCF7e')
const DEX = getAddress(requireEnv('MOCK_DEX_CONTRACT_ADDRESS'))
const OTHER = getAddress('0x000000000000000000000000000000000000dead')
/** Fake targets, one per rule, so one policy can hold every rule without them overlapping. */
const T = (n: number) => getAddress(pad(`0x${(0xa20200 + n).toString(16)}`, { size: 20 }))

const ERC20 = parseAbi([
  'function approve(address spender, uint256 amount) returns (bool)',
  'function transfer(address to, uint256 amount) returns (bool)',
  'function increaseAllowance(address spender, uint256 increment) returns (bool)',
  'event Approval(address indexed owner, address indexed spender, uint256 value)',
])
const DEX_ABI = parseAbi([
  'function demoSwap(uint256 amountIn) returns (uint256)',
  'event Swap(address indexed user, uint256 amountIn, uint256 amountOut)',
])
const ROUTER = parseAbi([
  'struct P { address tokenIn; address tokenOut; uint24 fee; address recipient; uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96; }',
  'function exactInputSingle(P params) returns (uint256)',
])
const only = (abi: readonly { type: string; name?: string }[], name: string) => abi.filter((x) => x.type === 'function' && x.name === name)

const approve = (spender: Hex, amount: bigint) => encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [spender, amount] })
const transfer = (to: Hex, amount: bigint) => encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [to, amount] })
const increase = (spender: Hex, amount: bigint) => encodeFunctionData({ abi: ERC20, functionName: 'increaseAllowance', args: [spender, amount] })
const swap = (amount: bigint) => encodeFunctionData({ abi: DEX_ABI, functionName: 'demoSwap', args: [amount] })
const exactInput = (recipient: Hex, amountIn: bigint) =>
  encodeFunctionData({
    abi: ROUTER,
    functionName: 'exactInputSingle',
    args: [{ tokenIn: USDC, tokenOut: OTHER, fee: 3000, recipient, amountIn, amountOutMinimum: 1n, sqrtPriceLimitX96: 0n }],
  })

type Cond = Record<string, unknown>
const tx = (field: string, operator: string, value: string): Cond => ({ field_source: 'ethereum_transaction', field, operator, value })
const call = (field: string, operator: string, value: string | string[], abi: unknown): Cond => ({ field_source: 'ethereum_calldata', field, operator, value, abi })
const approveAbi = only(ERC20, 'approve')
const swapAbi = only(DEX_ABI, 'demoSwap')
const to = (a: string): Cond[] => [tx('chain_id', 'eq', String(CHAIN)), tx('to', 'eq', a)]
const rule = (name: string, method: string, conditions: Cond[], action = 'ALLOW') => ({ name, method, action, conditions })

const CAP = 1_000_000n // 1 USDC
const BIG = 100n * 10n ** 18n
const SWAP_CAP = 5n * 10n ** 18n // well under the 100e18 the contract accepts, so only the policy can refuse

const S = 'eth_signTransaction'
const signRules = [
  rule('s1-approve', S, [...to(T(1)), call('approve.spender', 'eq', DEX, approveAbi), call('approve.amount', 'lte', String(CAP), approveAbi)]),
  rule('s2-hex-cap', S, [...to(T(2)), call('approve.amount', 'lte', `0x${CAP.toString(16)}`, approveAbi)]),
  rule('s3-big-cap', S, [...to(T(3)), call('approve.amount', 'lte', String(BIG), approveAbi)]),
  rule('s4-lower-spender', S, [...to(T(4)), call('approve.spender', 'eq', DEX.toLowerCase(), approveAbi)]),
  rule('s5-spender-list', S, [...to(T(5)), call('approve.spender', 'in', [DEX, USDC], approveAbi)]),
  rule('s6-function-name', S, [...to(T(6)), call('function_name', 'eq', 'approve', approveAbi)]),
  rule('s7-allow-all', S, to(T(7))),
  rule('s7-deny-big', S, [...to(T(7)), call('approve.amount', 'gt', String(CAP), approveAbi)], 'DENY'),
  rule('s8-length', S, [...to(T(8)), tx('data_byte_length', 'eq', '68'), call('approve.amount', 'lte', String(CAP), approveAbi)]),
  rule('s9-value', S, [...to(T(9)), tx('value', 'lte', '0')]),
  rule('s10-value-cap', S, [...to(T(10)), tx('value', 'lte', String(10n ** 18n))]),
]
const tupleRules = [rule('t1-tuple', S, [...to(T(20)), call('exactInputSingle.params.recipient', 'eq', DEX, only(ROUTER, 'exactInputSingle')), call('exactInputSingle.params.amountIn', 'lte', String(CAP), only(ROUTER, 'exactInputSingle'))])]
const realRules = (method: string) => [
  rule('usdc-approve', method, [...to(USDC), call('approve.spender', 'eq', DEX, approveAbi), call('approve.amount', 'lte', String(CAP), approveAbi)]),
  rule('dex-swap', method, [...to(DEX), call('demoSwap.amountIn', 'lte', String(SWAP_CAP), swapAbi)]),
]
/** One signer per policy, all on one wallet, like the server signer next to the User in production. */
const POLICIES: Record<string, ReturnType<typeof rule>[]> = {
  main: [
    ...signRules,
    ...realRules('eth_sendTransaction'),
    rule('v1-value-lte-0', 'eth_sendTransaction', [...to(T(30)), tx('value', 'lte', '0')]),
    rule('v2-value-eq-0x0', 'eth_sendTransaction', [...to(T(31)), tx('value', 'eq', '0x0')]),
    rule('v3-no-value-condition', 'eth_sendTransaction', to(T(32))),
  ],
  batch: [
    ...realRules('wallet_sendCalls'),
    rule('b1-value-lte-0', 'wallet_sendCalls', [...to(T(33)), tx('value', 'lte', '0')]),
    rule('b2-no-value-condition', 'wallet_sendCalls', to(T(34))),
  ],
  tuple: tupleRules,
}

type Result = Record<string, unknown>
type State = { walletId?: string; address?: Hex; ownerKey?: string; fresh?: { id: string; ownerKey: string }[]; signers: Record<string, { id: string; key: string; policyId?: string; error?: unknown }> }
const load = (): State => (existsSync(STATE) ? (JSON.parse(readFileSync(STATE, 'utf8')) as State) : { signers: {} })
const store = (s: State) => {
  mkdirSync(DIR, { recursive: true })
  writeFileSync(STATE, JSON.stringify(s, null, 2), { mode: 0o600 })
}

const privy = new PrivyClient({ appId: requireEnv('PRIVY_APP_ID'), appSecret: requireEnv('PRIVY_APP_SECRET'), maxRetries: 0 })
const rpc = createPublicClient({ chain: baseSepolia, transport: http(process.env.RPC_URL || undefined) })
const auth = (key: string) => ({ authorization_private_keys: [key] })
const errorOf = (e: unknown) => (e instanceof APIError ? { status: e.status, error: e.error } : { message: e instanceof Error ? e.message : String(e) })
const isDenied = (e: unknown) => e instanceof APIError && JSON.stringify(e.error ?? e.message).includes('policy_violation')

async function setup(): Promise<Result> {
  const s = load()
  for (const [name, rules] of Object.entries(POLICIES)) {
    if (!s.signers[name]) {
      const kp = await generateP256KeyPair()
      const q = await privy.keyQuorums().create({ public_keys: [kp.publicKey], authorization_threshold: 1, display_name: `a2-02-test-${name}` })
      s.signers[name] = { id: q.id, key: kp.privateKey }
      store(s)
    }
    const signer = s.signers[name]
    if (signer.policyId) {
      await privy.policies().update(signer.policyId, { rules } as never)
      continue
    }
    try {
      const p = await privy.policies().create({ version: '1.0', name: `a2-02-test-${name}`, chain_type: 'ethereum', rules } as never)
      signer.policyId = p.id
      delete signer.error
    } catch (e) {
      signer.error = errorOf(e)
    }
    store(s)
  }
  if (!s.walletId) {
    const owner = await generateP256KeyPair()
    const w = await privy.wallets().create({
      chain_type: 'ethereum',
      owner: { public_key: owner.publicKey },
      // Never attach a signer without a policy: it could sign anything.
      additional_signers: Object.values(s.signers).filter((x) => x.policyId).map((x) => ({ signer_id: x.id, override_policy_ids: [x.policyId!] })),
    })
    Object.assign(s, { walletId: w.id, address: w.address, ownerKey: owner.privateKey })
    store(s)
  }
  return { wallet: s.address, policies: Object.fromEntries(Object.entries(s.signers).map(([k, v]) => [k, v.policyId ? 'created' : v.error])) }
}

type Case = [name: string, expect: 'allow' | 'deny' | 'observe', run: () => Promise<unknown>]
/** A refusal only counts when it is the policy that refused. */
async function judge([name, expect, run]: Case): Promise<Result> {
  let got: string
  let detail: unknown
  try {
    detail = await run()
    got = 'allow'
  } catch (e) {
    got = isDenied(e) ? 'deny' : 'other_error'
    detail = errorOf(e)
  }
  return { name, expect, got, ok: expect === 'observe' ? null : got === expect, ...(got === 'deny' ? {} : { detail }) }
}
const signerOf = (name: string) => {
  const s = load()
  const signer = s.signers[name]
  if (!s.walletId || !s.address || !signer?.policyId) throw new Error(`run setup first (${name})`)
  return { walletId: s.walletId, address: s.address, auth: auth(signer.key) }
}

async function sign(): Promise<Result> {
  const via = (name: string) => (target: Hex, data: Hex, value = '0x0') => async () => {
    const w = signerOf(name)
    await privy.wallets().ethereum().signTransaction(w.walletId, {
      params: { transaction: { to: target, data, value, chain_id: CHAIN, type: 2, nonce: 0, gas_limit: '0x30d40', max_fee_per_gas: '0x3b9aca00', max_priority_fee_per_gas: '0xf4240' } },
      authorization_context: w.auth,
    } as never)
    return 'signed'
  }
  const m = via('main')
  const dirty = concat([toFunctionSelector('approve(address,uint256)'), `0x${'ff'.repeat(12)}${DEX.slice(2)}`, pad('0x01', { size: 32 })])
  const cases: Case[] = [
    ['s1 cap exactly', 'allow', m(T(1), approve(DEX, CAP))],
    ['s1 amount 9 (string order would fail)', 'allow', m(T(1), approve(DEX, 9n))],
    ['s1 zero (revoke)', 'allow', m(T(1), approve(DEX, 0n))],
    ['s1 cap + 1', 'deny', m(T(1), approve(DEX, CAP + 1n))],
    ['s1 10x cap (string order would pass)', 'deny', m(T(1), approve(DEX, CAP * 10n))],
    ['s1 unlimited', 'deny', m(T(1), approve(DEX, maxUint256))],
    ['s1 other spender', 'deny', m(T(1), approve(OTHER, 1n))],
    ['s1 transfer with the same argument layout', 'deny', m(T(1), transfer(DEX, 1n))],
    ['s1 increaseAllowance', 'deny', m(T(1), increase(DEX, 1n))],
    ['s1 no calldata', 'deny', m(T(1), '0x')],
    ['s1 selector only', 'deny', m(T(1), toFunctionSelector('approve(address,uint256)'))],
    ['s1 dirty address bits', 'observe', m(T(1), dirty)],
    ['s1 trailing bytes', 'observe', m(T(1), concat([approve(DEX, 1n), `0x${'ab'.repeat(32)}`]))],
    ['s1 allowed call to an unlisted contract', 'deny', m(OTHER, approve(DEX, 1n))],
    ['s2 hex cap exactly', 'allow', m(T(2), approve(DEX, CAP))],
    ['s2 hex cap + 1', 'deny', m(T(2), approve(DEX, CAP + 1n))],
    ['s2 hex cap, 9', 'allow', m(T(2), approve(DEX, 9n))],
    ['s3 100e18 exactly', 'allow', m(T(3), approve(DEX, BIG))],
    ['s3 100e18 + 1 wei', 'deny', m(T(3), approve(DEX, BIG + 1n))],
    ['s3 99e18', 'allow', m(T(3), approve(DEX, BIG - 10n ** 18n))],
    ['s4 lower-case address in the policy', 'observe', m(T(4), approve(DEX, 1n))],
    ['s4 other spender', 'deny', m(T(4), approve(OTHER, 1n))],
    ['s5 listed 1', 'allow', m(T(5), approve(DEX, 1n))],
    ['s5 listed 2', 'allow', m(T(5), approve(USDC, 1n))],
    ['s5 unlisted', 'deny', m(T(5), approve(OTHER, 1n))],
    ['s6 approve', 'allow', m(T(6), approve(OTHER, maxUint256))],
    ['s6 transfer', 'deny', m(T(6), transfer(OTHER, 1n))],
    ['s7 DENY rule, small', 'allow', m(T(7), approve(DEX, 1n))],
    ['s7 DENY rule, big', 'deny', m(T(7), approve(DEX, CAP + 1n))],
    ['s7 DENY rule, other function', 'observe', m(T(7), increase(DEX, maxUint256))],
    ['s8 length pinned', 'allow', m(T(8), approve(DEX, 1n))],
    ['s8 length pinned, trailing bytes', 'deny', m(T(8), concat([approve(DEX, 1n), `0x${'ab'.repeat(32)}`]))],
    ['s9 value 0', 'allow', m(T(9), '0x')],
    ['s9 value 1 wei', 'deny', m(T(9), '0x', '0x1')],
    ['s9 value 1 ETH', 'deny', m(T(9), '0x', '0xde0b6b3a7640000')],
    ['control: value 1 wei, rule without a value condition', 'allow', m(T(7), '0x', '0x1')],
    ['s10 value 1 ETH (cap)', 'allow', m(T(10), '0x', '0xde0b6b3a7640000')],
    ['s10 value 9 wei', 'allow', m(T(10), '0x', '0x9')],
    ['s10 value 1 ETH + 1 wei', 'deny', m(T(10), '0x', '0xde0b6b3a7640001')],
  ]
  if (load().signers.tuple?.policyId) {
    const t = via('tuple')
    cases.push(
      ['t1 struct within', 'allow', t(T(20), exactInput(DEX, CAP))],
      ['t1 struct amount + 1', 'deny', t(T(20), exactInput(DEX, CAP + 1n))],
      ['t1 struct other recipient', 'deny', t(T(20), exactInput(OTHER, 1n))],
    )
  }
  const results: Result[] = []
  for (let i = 0; i < cases.length; i += 5) results.push(...(await Promise.all(cases.slice(i, i + 5).map(judge))))
  return { results }
}

async function follow(transactionId: string | undefined, wallet: Hex): Promise<Result> {
  if (!transactionId) return { status: 'no transaction id' }
  const until = Date.now() + 60_000
  while (Date.now() < until) {
    const t = await privy.transactions().get(transactionId)
    if (t.transaction_hash && t.status === 'confirmed') {
      const receipt = await rpc.getTransactionReceipt({ hash: t.transaction_hash as Hex })
      const events = receipt.logs.flatMap((l) => {
        try {
          const e = decodeEventLog({ abi: [...ERC20, ...DEX_ABI], data: l.data, topics: l.topics })
          const a = e.args as Record<string, unknown>
          return String(a.owner ?? a.user).toLowerCase() === wallet.toLowerCase() ? [`${e.eventName} ${String(a.value ?? a.amountIn)}`] : []
        } catch {
          return []
        }
      })
      return { status: t.status, hash: t.transaction_hash, events }
    }
    if (['failed', 'execution_reverted', 'provider_error'].includes(t.status)) return { status: t.status, hash: t.transaction_hash }
    await new Promise((r) => setTimeout(r, 2000))
  }
  return { status: 'timed_out' }
}

type Call = { to: Hex; data: Hex; value?: string }
type Target = { walletId: string; address: Hex }
const sendOne = (signer: string, c: Call, on?: Partial<Target>) => async () => {
  const w = { ...signerOf(signer), ...on }
  const r = await privy.wallets().ethereum().sendTransaction(w.walletId, {
    caip2: CAIP2, sponsor: true, idempotency_key: randomUUID(), authorization_context: w.auth,
    params: { transaction: { chain_id: CHAIN, value: '0x0', ...c } },
  } as never)
  return follow((r as { transaction_id?: string }).transaction_id, w.address)
}
const sendMany = (signer: string, calls: Call[], on?: Partial<Target>) => async () => {
  const w = { ...signerOf(signer), ...on }
  const r = await privy.wallets().ethereum().sendCalls(w.walletId, {
    caip2: CAIP2, sponsor: true, idempotency_key: randomUUID(), authorization_context: w.auth,
    params: { calls: calls.map((c) => ({ value: '0x0', ...c })) },
  } as never)
  return follow((r as { transaction_id?: string }).transaction_id, w.address)
}
/** Refusals first and together; the ones that go on chain one at a time. */
async function runSends(cases: Case[]): Promise<Result> {
  const denied = await Promise.all(cases.filter((c) => c[1] !== 'allow').map(judge))
  const allowed: Result[] = []
  for (const c of cases.filter((x) => x[1] === 'allow')) allowed.push(await judge(c))
  return { results: [...denied, ...allowed] }
}

const U = (data: Hex): Call => ({ to: USDC, data })
const D = (amount: bigint): Call => ({ to: DEX, data: swap(amount) })
const send = () =>
  runSends([
    ['swap 5 (cap)', 'allow', sendOne('main', D(SWAP_CAP))],
    ['swap 5 + 1 wei', 'deny', sendOne('main', D(SWAP_CAP + 1n))],
    ['swap 50 (contract accepts it)', 'deny', sendOne('main', D(10n * SWAP_CAP))],
    ['approve DEX 1 USDC (cap)', 'allow', sendOne('main', U(approve(DEX, CAP)))],
    ['approve DEX 1.000001 USDC', 'deny', sendOne('main', U(approve(DEX, CAP + 1n)))],
    ['approve DEX unlimited', 'deny', sendOne('main', U(approve(DEX, maxUint256)))],
    ['approve another spender', 'deny', sendOne('main', U(approve(OTHER, 1n)))],
    ['increaseAllowance DEX', 'deny', sendOne('main', U(increase(DEX, 1n)))],
    ['transfer 0 to DEX', 'deny', sendOne('main', U(transfer(DEX, 0n)))],
    ['revoke (approve 0)', 'allow', sendOne('main', U(approve(DEX, 0n)))],
    ['value lte "0", 0', 'allow', sendOne('main', { to: T(30), data: '0x' })],
  ])
const batch = () =>
  runSends([
    ['approve + swap, both within', 'allow', sendMany('batch', [U(approve(DEX, CAP)), D(SWAP_CAP)])],
    ['second call over the cap', 'deny', sendMany('batch', [U(approve(DEX, CAP)), D(SWAP_CAP + 1n)])],
    ['first call over the cap', 'deny', sendMany('batch', [U(approve(DEX, CAP + 1n)), D(1n)])],
    ['first call to another spender', 'deny', sendMany('batch', [U(approve(OTHER, 1n)), D(1n)])],
    ['a call to an unlisted contract added', 'deny', sendMany('batch', [U(approve(DEX, 1n)), D(1n), { to: OTHER, data: '0x' }])],
    ['batch when only single sends are allowed', 'deny', sendMany('main', [U(approve(DEX, 1n)), D(1n)])],
    ['single send when only batches are allowed', 'deny', sendOne('batch', D(1n))],
    ['revoke', 'allow', sendMany('batch', [U(approve(DEX, 0n))])],
  ])

/**
 * The test wallets hold no ETH. Once a wallet has sent a sponsored transaction, Privy's simulation stops a
 * value transfer before the policy is asked; on a wallet that never sent, the policy answers first. So this
 * uses a new wallet, and the controls (no value condition) show what "the policy let it through" looks like.
 */
async function value(): Promise<Result> {
  const s = load()
  const owner = await generateP256KeyPair()
  const w = await privy.wallets().create({
    chain_type: 'ethereum',
    owner: { public_key: owner.publicKey },
    additional_signers: ['main', 'batch'].map((n) => ({ signer_id: s.signers[n].id, override_policy_ids: [s.signers[n].policyId!] })),
  })
  s.fresh = [...(s.fresh ?? []), { id: w.id, ownerKey: owner.privateKey }]
  store(s)
  const on: Target = { walletId: w.id, address: w.address as Hex }
  const wei = (n: number): Call => ({ to: T(n), data: '0x', value: '0x1' })
  const cases: Case[] = [
    ['send: value lte "0", 1 wei', 'deny', sendOne('main', wei(30), on)],
    ['send: value eq "0x0", 1 wei', 'deny', sendOne('main', wei(31), on)],
    ['send: 1 wei to an unlisted address', 'deny', sendOne('main', { ...wei(30), to: OTHER }, on)],
    ['batch: value lte "0", 1 wei', 'deny', sendMany('batch', [D(1n), wei(33)], on)],
    // Last: these are the ones that may reach the chain.
    ['control send: 1 wei, no value condition', 'observe', sendOne('main', wei(32), on)],
    ['control batch: 1 wei, no value condition', 'observe', sendMany('batch', [D(1n), wei(34)], on)],
  ]
  const results: Result[] = []
  for (const c of cases) results.push(await judge(c))
  return { wallet: w.address, results }
}

async function cleanup(): Promise<Result> {
  const s = load()
  const out: Result = {}
  const step = async (name: string, run: () => Promise<unknown>) => {
    try {
      await run()
      out[name] = 'done'
    } catch (e) {
      out[name] = errorOf(e)
    }
  }
  if (s.walletId) {
    await step('detach signers', () => privy.wallets().update(s.walletId!, { additional_signers: [], authorization_context: auth(s.ownerKey!) }))
    if (out['detach signers'] !== 'done') return out
  }
  for (const w of s.fresh ?? []) {
    await step(`detach signers ${w.id}`, () => privy.wallets().update(w.id, { additional_signers: [], authorization_context: auth(w.ownerKey) }))
  }
  for (const [name, x] of Object.entries(s.signers)) {
    if (x.policyId) await step(`delete policy ${name}`, () => privy.policies().delete(x.policyId!, {}))
    await step(`delete signer ${name}`, () => privy.keyQuorums().delete(x.id, { authorization_context: auth(x.key) }))
  }
  if (Object.values(out).every((v) => v === 'done')) rmSync(STATE)
  return out
}

const steps: Record<string, () => Promise<Result>> = { setup, sign, send, batch, value, cleanup }
async function main() {
  const name = process.argv[2]
  if (!name || !Object.hasOwn(steps, name)) {
    console.error(`usage: pnpm spike:policy <${Object.keys(steps).join('|')}>`)
    process.exit(2)
  }
  const result = await steps[name]()
  mkdirSync(DIR, { recursive: true })
  writeFileSync(`${DIR}/a2-02-${name}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`, JSON.stringify(result, null, 2))
  if (Array.isArray(result.results)) {
    for (const r of result.results as Result[]) console.info(`${r.ok === null ? '·' : r.ok ? 'ok  ' : 'DIFF'} ${String(r.got).padEnd(11)} ${r.name}${r.detail && r.detail !== 'signed' ? ` ${JSON.stringify(r.detail).slice(0, 260)}` : ''}`)
  } else console.info(JSON.stringify(result, null, 2))
}
main().catch((e) => {
  console.error('[spike] failed', JSON.stringify(errorOf(e)))
  process.exit(1)
})
