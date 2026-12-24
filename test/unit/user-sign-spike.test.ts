import { decodeFunctionData, parseAbi, type Hex, type TransactionSerializableEIP1559 } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { beforeEach, describe, expect, it } from 'vitest'

// The throwaway A2-06 test service (test/live/user-sign). It holds a Privy app secret and passes on
// sponsored requests, so what it refuses is pinned here.
import { cleanText, createApp, DEX, USDC, type PrivyRequest } from '../live/user-sign/app.mjs'

const ABI = parseAbi(['function demoSwap(uint256 amountIn) returns (uint256)', 'function approve(address spender, uint256 amount) returns (bool)'])
const owner = privateKeyToAccount(generatePrivateKey())
const T0 = 1_800_000_000_000

let now: number
let balance: bigint
let sent: { request: PrivyRequest; signature: string }[]
let jwts: string[]
let raw: Hex[]
let logs: string[]
let app: (r: Request) => Promise<Response>

beforeEach(() => {
  now = T0
  balance = 10n ** 16n
  sent = []
  jwts = []
  raw = []
  logs = []
  app = createApp({
    appId: 'app',
    secret: 's3cret',
    now: () => now,
    log: (e, f) => void logs.push(`${e} ${JSON.stringify(f)}`),
    privy: {
      verify: async (t) => {
        if (!t.startsWith('ok-')) throw new Error('bad token')
        return t.slice(3)
      },
      wallet: async (u) => (u === 'nowallet' ? null : { id: `w-${u}`, address: owner.address }),
      send: async (request, signature) => {
        sent.push({ request, signature })
        return 'tx-1'
      },
      sendWithJwt: async (_w, _b, jwt) => {
        jwts.push(jwt)
        return 'tx-2'
      },
      transaction: async () => ({ status: 'confirmed', hash: null, walletId: 'w-alice' }),
    },
    rpc: {
      getBalance: async () => balance,
      estimateFeesPerGas: async () => ({ maxFeePerGas: 1_000_000_000n, maxPriorityFeePerGas: 1_000_000n }),
      getTransactionCount: async () => 7,
      sendRawTransaction: async ({ serializedTransaction }: { serializedTransaction: Hex }) => {
        raw.push(serializedTransaction)
        return `0x${'1'.repeat(64)}`
      },
    },
  })
})

const call = async (path: string, body: unknown, user: string | null = 'alice') => {
  const r = await app(new Request(`https://t.example/api/${path}`, { method: 'POST', headers: user ? { authorization: `Bearer ok-${user}` } : {}, body: JSON.stringify(body) }))
  return { status: r.status, body: await r.json() }
}
const prepare = (over = {}) => call('prepare', { plan: 'swap', mode: 'auth', ...over })

describe('user-sign test service', () => {
  it('needs a login token', async () => {
    for (const path of ['prepare', 'send', 'status', 'report']) expect((await call(path, {}, null)).status).toBe(401)
    expect((await call('send', {}, 'alice')).body.error).toBe('terms_invalid')
  })

  it('makes the transactions itself and ignores ones sent in', async () => {
    const { body } = await prepare({ steps: [{ to: '0xevil', data: '0x' }], to: '0xevil', plan: 'approve-swap' })
    const calls = body.request.body.params.calls
    expect(calls.map((c: { to: string }) => c.to)).toEqual([USDC, DEX])
    expect(decodeFunctionData({ abi: ABI, data: calls[0].data }).args).toEqual([DEX, 1_000_000n])
    expect(body.request.headers['privy-request-expiry']).toBe(String(T0 + 180_000))
    expect((await prepare({ plan: 'constructor' })).status).toBe(400)
    expect((await prepare({ mode: 'other' })).status).toBe(400)
  })

  it('passes on exactly what the User signed', async () => {
    const { body } = await prepare()
    expect((await call('send', { token: body.token, signature: 'sig' })).body).toEqual({ transactionId: 'tx-1' })
    expect(sent).toEqual([{ request: body.request, signature: 'sig' }])
  })

  it('refuses expired, changed and other people’s terms', async () => {
    const { body } = await prepare({ short: true })
    expect((await call('send', { token: body.token, signature: 'sig' }, 'bob')).body.error).toBe('terms_not_yours')
    const [part, mac] = body.token.split('.')
    const changed = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(part, 'base64url').toString()), expiresAt: T0 * 2 })).toString('base64url')
    expect((await call('send', { token: `${changed}.${mac}`, signature: 'sig' })).body.error).toBe('terms_invalid')
    now += 20_000
    expect((await call('send', { token: body.token, signature: 'sig' })).body.error).toBe('terms_expired')
    expect(sent).toHaveLength(0)
  })

  it('probes: passes an expired request on, and changes a signed one', async () => {
    const expired = (await prepare({ probe: 'expired', late: 30 })).body
    await call('send', { token: expired.token, signature: 'sig' })
    expect(sent[0].request.headers['privy-request-expiry']).toBe(String(now - 30_000))
    expect((await prepare({ probe: 'expired', late: -600 })).status).toBe(400)
    expect((await prepare({ probe: 'expired' })).status).toBe(400)
    const tampered = (await prepare({ probe: 'tampered' })).body
    await call('send', { token: tampered.token, signature: 'sig' })
    expect(sent[1].request.body.params.transaction!.data).not.toBe(tampered.request.body.params.transaction.data)
    expect((await prepare({ mode: 'jwt', probe: 'tampered' })).status).toBe(400)
  })

  it('checks the gas balance before any prompt (FR-WAL-19)', async () => {
    balance = 0n
    expect((await prepare({ mode: 'wallet' })).body).toMatchObject({ error: 'insufficient_gas', coin: 'ETH', address: owner.address })
    expect((await prepare({ mode: 'auth' })).status).toBe(200)
  })

  describe('signed in the browser, sent by the server', () => {
    const toTx = (t: Record<string, string & number>, over = {}) =>
      ({ type: 'eip1559', chainId: t.chainId, nonce: t.nonce, to: t.to, data: t.data, value: 0n, gas: BigInt(t.gasLimit), maxFeePerGas: BigInt(t.maxFeePerGas), maxPriorityFeePerGas: BigInt(t.maxPriorityFeePerGas), ...over }) as TransactionSerializableEIP1559

    it('sends the transaction it made', async () => {
      const { body } = await prepare({ mode: 'sign' })
      const signed = await owner.signTransaction(toTx(body.txs[0]))
      expect((await call('send', { token: body.token, signed: [signed] })).body.hashes).toHaveLength(1)
      expect(raw).toEqual([signed])
    })

    it.each([
      ['another target', { to: USDC }],
      ['other data', { data: '0x1234' }],
      ['a value', { value: 1n }],
      ['another chain', { chainId: 8453 }],
      ['a higher gas cost', { gas: 10_000_000n }],
    ])('refuses %s', async (_what, over) => {
      const { body } = await prepare({ mode: 'sign' })
      expect((await call('send', { token: body.token, signed: [await owner.signTransaction(toTx(body.txs[0], over))] })).body.error).toBe('signed_tx_differs')
      expect(raw).toHaveLength(0)
    })

    it('refuses another signer, a missing step and an expired quote', async () => {
      const { body } = await prepare({ mode: 'sign' })
      const other = await privateKeyToAccount(generatePrivateKey()).signTransaction(toTx(body.txs[0]))
      expect((await call('send', { token: body.token, signed: [other] })).body.error).toBe('signed_tx_differs')
      expect((await call('send', { token: body.token, signed: [] })).status).toBe(400)
      expect((await call('send', { token: body.token, signed: ['0x00'] })).body.error).toBe('signed_tx_invalid')
      now += 180_000
      expect((await call('send', { token: body.token, signed: [await owner.signTransaction(toTx(body.txs[0]))] })).body.error).toBe('terms_expired')
      expect(raw).toHaveLength(0)
    })
  })

  it('only shows transactions of the wallet in the terms, and limits requests', async () => {
    const bob = await call('prepare', { plan: 'swap', mode: 'auth' }, 'bob')
    expect((await call('status', { token: bob.body.token, transactionId: 'tx-1' }, 'bob')).body.error).toBe('terms_not_yours')
    let last = 200
    for (let i = 0; i < 121; i++) last = (await prepare()).status
    expect(last).toBe(429)
  })

  it('logs no tokens, signatures or user ids', async () => {
    const { body } = await prepare({ mode: 'jwt' })
    await call('send', { token: body.token })
    expect(jwts).toEqual(['ok-alice'])
    await call('report', { scenario: 'A', outcome: 'error', windows: 1, detail: `eyJhbGciOi.eyJzdWIi.abc ${'A'.repeat(80)}` })
    const all = logs.join('\n')
    expect(all).toContain('[jwt]')
    expect(all).toContain('[long]')
    expect(all).not.toMatch(/alice|eyJ|AAAA/)
    expect(cleanText(null)).toBe('')
  })
})
