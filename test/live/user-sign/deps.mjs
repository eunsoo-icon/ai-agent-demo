// The real Privy and Base Sepolia behind app.mjs. Keys come from env and are never logged.
import { PrivyClient } from '@privy-io/node'
import { createPublicClient, getAddress, http } from 'viem'
import { baseSepolia } from 'viem/chains'

import { consoleLog, createApp } from './app.mjs'

export function createFromEnv(env) {
  const appId = env.TEST_PRIVY_APP_ID
  const appSecret = env.TEST_PRIVY_APP_SECRET
  if (!appId || !appSecret) throw new Error('TEST_PRIVY_APP_ID and TEST_PRIVY_APP_SECRET are required')
  const client = new PrivyClient({ appId, appSecret, maxRetries: 0 })
  const need = (id) => {
    if (!id) throw new Error('accepted without a transaction id')
    return id
  }
  const privy = {
    verify: async (token) => (await client.utils().auth().verifyAccessToken(token)).user_id,
    async wallet(userId) {
      const user = await client.users()._get(userId)
      const w = user.linked_accounts.find((a) => a.type === 'wallet' && a.chain_type === 'ethereum' && a.wallet_client_type === 'privy' && a.id)
      return w ? { id: w.id, address: getAddress(w.address) } : null
    },
    async send(request, signature) {
      const res = await fetch(request.url, {
        method: request.method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Basic ${Buffer.from(`${appId}:${appSecret}`).toString('base64')}`,
          ...request.headers,
          'privy-authorization-signature': signature,
        },
        body: JSON.stringify(request.body),
        signal: AbortSignal.timeout(30_000),
      })
      const text = await res.text()
      if (!res.ok) throw Object.assign(new Error('privy refused'), { status: res.status, detail: text })
      return need(JSON.parse(text).data?.transaction_id)
    },
    async sendWithJwt(walletId, body, jwt, { idempotencyKey, expiresAt }) {
      const { method, ...rest } = body
      const eth = client.wallets().ethereum()
      const input = { ...rest, idempotency_key: idempotencyKey, request_expiry: expiresAt, authorization_context: { user_jwts: [jwt] } }
      const r = await (method === 'wallet_sendCalls' ? eth.sendCalls(walletId, input) : eth.sendTransaction(walletId, input))
      return need(r.transaction_id)
    },
    async transaction(id) {
      const t = await client.transactions().get(id)
      return { status: t.status, hash: t.transaction_hash || null, walletId: t.wallet_id }
    },
  }
  const rpc = createPublicClient({ chain: baseSepolia, transport: http(env.TEST_RPC_URL || undefined) })
  return createApp({ privy, rpc, appId, secret: `user-sign-test:${appSecret}`, now: Date.now, log: consoleLog })
}
