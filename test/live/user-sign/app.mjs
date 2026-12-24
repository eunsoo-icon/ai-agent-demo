// Throwaway test service for A2-06: can the User approve and sign a level 3 transaction on our own
// page with Privy? Base Sepolia only, separate Privy app and Vercel project, not part of agent-quest.
//
// The server makes every transaction (the "terms") from a fixed list; the browser never sends one in.
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'

import { decodeEventLog, encodeFunctionData, parseAbi, parseTransaction, recoverTransactionAddress } from 'viem'

export const CHAIN_ID = 84532
export const CAIP2 = `eip155:${CHAIN_ID}`
/** The mock partner DEX of agent-quest: internal bookkeeping only, nothing of value moves. */
export const DEX = '0x3c02E38B5D44311fC90c3F9723e8e42482a0cea1'
/** Circle's test USDC on Base Sepolia. The DEX above has no code that could spend an allowance. */
export const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e'
const PRIVY_API = 'https://api.privy.io'
const SWAP_IN = 10n ** 18n
const APPROVE_AMOUNT = 1_000_000n
const GAS_LIMIT = 150_000n
const MAX_BODY = 20_000
const PER_USER = { prepare: 120, send: 60 } // per hour and server instance

const ABI = parseAbi([
  'function demoSwap(uint256 amountIn) returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'event Swap(address indexed user, uint256 amountIn, uint256 amountOut)',
  'event Approval(address indexed owner, address indexed spender, uint256 value)',
])
const swapStep = (amount = SWAP_IN) => ({
  kind: 'swap',
  to: DEX,
  data: encodeFunctionData({ abi: ABI, functionName: 'demoSwap', args: [amount] }),
  value: '0x0',
  title: '모의 스왑',
  detail: '모의 토큰 1.0 → 최소 0.997 (실제 자산은 움직이지 않음)',
  target: '모의 파트너 DEX',
})
const approveStep = (amount) => ({
  kind: 'approve',
  to: USDC,
  data: encodeFunctionData({ abi: ABI, functionName: 'approve', args: [DEX, amount] }),
  value: '0x0',
  title: amount ? '사용 허가 (approve)' : '사용 허가 해제',
  detail: amount ? '모의 파트너 DEX 가 내 테스트 USDC 를 1.0 까지 쓰도록 허가' : '모의 파트너 DEX 의 테스트 USDC 사용 허가를 0 으로',
  target: '테스트 USDC',
})
const PLANS = {
  swap: () => [swapStep()],
  'approve-swap': () => [approveStep(APPROVE_AMOUNT), swapStep()],
  revoke: () => [approveStep(0n)],
}
// wallet: the browser signs and sends, the User pays gas.
// sign:   the browser signs, the server checks and sends, the User pays gas.
// jwt:    the server sends with the User's login token, gas sponsored.
// auth:   the browser signs this one API request, the server passes it on, gas sponsored.
export const MODES = ['wallet', 'sign', 'jwt', 'auth']
// Checks that must fail at Privy, so they are passed on although we know better.
export const PROBES = ['expired', 'tampered']
// How long ago an `expired` probe ran out, in seconds: shows how much delay Privy lets pass.
export const LATE = [5, 30, 60, 300, 3600]

const json = (status, body) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } })
class Refused extends Error {
  constructor(status, code, extra) {
    super(code)
    Object.assign(this, { status, code, extra })
  }
}

/** Privy and RPC messages for the result list: no tokens, no signatures, short. */
export function cleanText(v) {
  return String(v ?? '')
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, '[jwt]')
    .replace(/0x[0-9a-fA-F]{130,}/g, '[hex]')
    .replace(/[A-Za-z0-9+/_-]{64,}={0,2}/g, '[long]')
    .slice(0, 400)
}

const hex = (v) => `0x${BigInt(v).toString(16)}`

/**
 * deps: privy { verify(token) → userId, wallet(userId) → {id,address}|null, send(req, headers),
 * sendWithJwt(walletId, body, jwt, options), transaction(id) }, rpc (viem public client), secret, appId, now (ms), log
 */
export function createApp({ privy, rpc, secret, appId, now, log = () => {} }) {
  const mac = (s) => createHmac('sha256', secret).update(s).digest()
  const seal = (terms) => {
    const body = Buffer.from(JSON.stringify(terms)).toString('base64url')
    return `${body}.${mac(body).toString('base64url')}`
  }
  const open = (token, userId) => {
    const [body, sig] = String(token ?? '').split('.')
    const given = Buffer.from(sig ?? '', 'base64url')
    const want = mac(body ?? '')
    if (given.length !== want.length || !timingSafeEqual(given, want)) throw new Refused(400, 'terms_invalid')
    const terms = JSON.parse(Buffer.from(body, 'base64url').toString())
    if (terms.userId !== userId) throw new Refused(403, 'terms_not_yours')
    return terms
  }
  const counts = new Map()
  const limit = (what, userId) => {
    const key = `${what}:${userId}:${Math.floor(now() / 3_600_000)}`
    const n = (counts.get(key) ?? 0) + 1
    counts.set(key, n)
    if (n > PER_USER[what]) throw new Refused(429, 'rate_limited')
  }

  /** The exact Privy request for sponsored sending: two steps become one atomic batch. */
  const privyRequest = (terms) => {
    const calls = terms.steps.map((s) => ({ to: s.to, data: s.data, value: s.value }))
    const body =
      calls.length === 1
        ? { method: 'eth_sendTransaction', chain_type: 'ethereum', caip2: CAIP2, sponsor: true, params: { transaction: { chain_id: CHAIN_ID, ...calls[0] } } }
        : { method: 'wallet_sendCalls', chain_type: 'ethereum', caip2: CAIP2, sponsor: true, params: { calls } }
    return {
      version: 1,
      method: 'POST',
      url: `${PRIVY_API}/v1/wallets/${terms.walletId}/rpc`,
      body,
      // The quote's expiry is part of what the User signs, so Privy enforces it too.
      headers: { 'privy-app-id': appId, 'privy-idempotency-key': terms.id, 'privy-request-expiry': String(terms.expiresAt) },
    }
  }

  async function prepare(user, input) {
    limit('prepare', user.id)
    const plan = Object.hasOwn(PLANS, input.plan) ? PLANS[input.plan]() : null
    if (!plan || !MODES.includes(input.mode)) throw new Refused(400, 'bad_request')
    const probe = PROBES.includes(input.probe) ? input.probe : null
    if (probe && input.mode !== 'auth') throw new Refused(400, 'bad_request')
    if (probe === 'expired' && !LATE.includes(input.late)) throw new Refused(400, 'bad_request')
    const wallet = await privy.wallet(user.id)
    if (!wallet) throw new Refused(409, 'wallet_not_ready')
    const ttlSec = probe === 'expired' ? -input.late : input.short === true ? 20 : 180
    const balance = await rpc.getBalance({ address: wallet.address })
    const terms = {
      id: randomUUID(),
      userId: user.id,
      walletId: wallet.id,
      wallet: wallet.address,
      mode: input.mode,
      probe,
      steps: plan,
      expiresAt: now() + ttlSec * 1000,
    }
    let txs
    if (input.mode === 'wallet' || input.mode === 'sign') {
      const [fees, nonce] = await Promise.all([rpc.estimateFeesPerGas(), rpc.getTransactionCount({ address: wallet.address, blockTag: 'pending' })])
      // Execution gas with room to spare, plus a margin for the L1 data fee. Checked before any prompt (FR-WAL-19).
      const need = GAS_LIMIT * BigInt(plan.length) * fees.maxFeePerGas + 2_000_000_000_000n
      if (balance < need) throw new Refused(409, 'insufficient_gas', { coin: 'ETH', network: 'Base Sepolia', address: wallet.address, have: String(balance), need: String(need) })
      txs = plan.map((s, i) => ({
        to: s.to, data: s.data, value: s.value, chainId: CHAIN_ID, type: 2, nonce: nonce + i, gasLimit: hex(GAS_LIMIT),
        maxFeePerGas: hex(fees.maxFeePerGas), maxPriorityFeePerGas: hex(fees.maxPriorityFeePerGas),
      }))
      terms.maxCost = String(GAS_LIMIT * fees.maxFeePerGas)
    }
    return {
      token: seal(terms),
      terms: { id: terms.id, wallet: terms.wallet, network: 'Base Sepolia', steps: plan.map(({ title, detail, target, to }) => ({ title, detail, target, to })), expiresAt: terms.expiresAt, now: now(), sponsored: !txs },
      balance: String(balance),
      txs,
      request: input.mode === 'auth' ? privyRequest(terms) : undefined,
    }
  }

  async function send(user, input, accessToken) {
    limit('send', user.id)
    const terms = open(input.token, user.id)
    const late = now() >= terms.expiresAt
    if (late && terms.probe !== 'expired') throw new Refused(409, 'terms_expired')

    if (terms.mode === 'sign') {
      const signed = Array.isArray(input.signed) ? input.signed : []
      if (signed.length !== terms.steps.length) throw new Refused(400, 'bad_request')
      for (const [i, raw] of signed.entries()) {
        let tx, from
        try {
          tx = parseTransaction(raw)
          from = await recoverTransactionAddress({ serializedTransaction: raw })
        } catch {
          throw new Refused(400, 'signed_tx_invalid')
        }
        const s = terms.steps[i]
        const same =
          from.toLowerCase() === terms.wallet.toLowerCase() && tx.chainId === CHAIN_ID && tx.to?.toLowerCase() === s.to.toLowerCase() &&
          tx.data === s.data && (tx.value ?? 0n) === 0n && (tx.gas ?? 0n) * (tx.maxFeePerGas ?? tx.gasPrice ?? 0n) <= BigInt(terms.maxCost)
        if (!same) throw new Refused(400, 'signed_tx_differs')
      }
      const hashes = []
      for (const raw of signed) {
        const hash = await rpc.sendRawTransaction({ serializedTransaction: raw })
        hashes.push(hash)
      }
      return { hashes }
    }
    const request = privyRequest(terms)
    if (terms.mode === 'jwt') {
      return { transactionId: await privy.sendWithJwt(terms.walletId, request.body, accessToken, { idempotencyKey: terms.id, expiresAt: terms.expiresAt }) }
    }
    if (terms.mode === 'auth') {
      if (typeof input.signature !== 'string' || input.signature.length > 500) throw new Refused(400, 'bad_request')
      // The signature was made over the original request; Privy has to notice the change.
      if (terms.probe === 'tampered') request.body.params.transaction.data = swapStep(2n * SWAP_IN).data
      return { transactionId: await privy.send(request, input.signature) }
    }
    throw new Refused(400, 'bad_request')
  }

  /** What happened on chain, read from the receipt and not from what the browser says. */
  async function status(user, input) {
    const terms = open(input.token, user.id)
    let hash = /^0x[0-9a-f]{64}$/i.test(input.hash ?? '') ? input.hash : null
    let provider = null
    if (!hash && typeof input.transactionId === 'string' && /^[\w-]{1,80}$/.test(input.transactionId)) {
      const t = await privy.transaction(input.transactionId)
      if (t.walletId !== terms.walletId) throw new Refused(403, 'terms_not_yours')
      provider = t.status
      hash = t.hash
    }
    if (!hash) return { provider, hash: null, receipt: null, events: [] }
    const receipt = await rpc.getTransactionReceipt({ hash }).catch(() => null)
    if (!receipt) return { provider, hash, receipt: null, events: [] }
    const events = receipt.logs.flatMap((l) => {
      if (![DEX, USDC].some((a) => a.toLowerCase() === l.address.toLowerCase())) return []
      try {
        const e = decodeEventLog({ abi: ABI, data: l.data, topics: l.topics })
        return (e.args.user ?? e.args.owner)?.toLowerCase() === terms.wallet.toLowerCase() ? [e.eventName] : []
      } catch {
        return []
      }
    })
    return { provider, hash, receipt: receipt.status, events }
  }

  /** One line per finished scenario, so the result can be read from the logs. No account data. */
  function report(user, input) {
    const text = (v, n) => cleanText(v).slice(0, n)
    log('result', {
      who: createHash('sha256').update(user.id).digest('hex').slice(0, 8),
      scenario: text(input.scenario, 40),
      outcome: text(input.outcome, 40),
      windows: Number.isInteger(input.windows) ? input.windows : null,
      ms: Number.isFinite(input.ms) ? Math.round(input.ms) : null,
      detail: text(input.detail, 400),
      browser: text(input.browser, 200),
    })
    return { ok: true }
  }

  return async function handle(request) {
    const path = new URL(request.url).pathname
    try {
      if (path === '/api/config' && request.method === 'GET') return json(200, { appId, chainId: CHAIN_ID })
      const routes = { '/api/prepare': prepare, '/api/send': send, '/api/status': status, '/api/report': report }
      const route = Object.hasOwn(routes, path) ? routes[path] : null
      if (!route || request.method !== 'POST') return json(404, { error: 'not_found' })
      const accessToken = /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '')?.[1]
      const userId = accessToken ? await privy.verify(accessToken).catch(() => null) : null
      if (!userId) return json(401, { error: 'sign_in_first' })
      const text = await request.text()
      let input = null
      if (text.length <= MAX_BODY) {
        try {
          input = JSON.parse(text)
        } catch {}
      }
      if (!input || typeof input !== 'object') return json(400, { error: 'bad_request' })
      return json(200, await route({ id: userId }, input, accessToken))
    } catch (e) {
      if (e instanceof Refused) return json(e.status, { error: e.code, ...e.extra })
      const detail = cleanText(e?.detail ?? e?.shortMessage ?? e?.message)
      log('failed', { path, status: e?.status ?? null, detail })
      return json(502, { error: 'provider_refused', status: e?.status ?? null, detail })
    }
  }
}

export const consoleLog = (event, fields) => console.log(`[user-sign-test] ${event} ${JSON.stringify(fields)}`)
