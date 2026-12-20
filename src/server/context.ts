import 'server-only'

import { PrivyClient } from '@privy-io/node'

import { FakeIdentityProvider, PrivyIdentityProvider, type IdentityProvider } from '@/server/auth/identity'
import { getEnv } from '@/server/config/env'
import { companyIdFromOrigin } from '@/server/config/public'
import { getDb } from '@/server/db/client'
import type { ConsentDeps } from '@/server/oauth/consent'
import { PgAccessTokenStore } from '@/server/oauth/tokens'
import { AgentKeyResolver } from '@/server/poppy/agentKeys'
import type { PoppyDeps } from '@/server/poppy/request'
import { safeFetchJson, withTestOverrides } from '@/server/poppy/safeFetch'
import { DelegationCache } from '@/server/poppy/session'
import { FakeWalletService, PrivyWalletService, type WalletService } from '@/server/wallet/service'

// Dependencies for route handlers and Server Actions in the running app. Tests build their own
// (PGlite, in-memory client metadata, fake identity and wallet) and call the same functions.

export type AppDeps = PoppyDeps & ConsentDeps & { publicOrigin: string }

let cached: AppDeps | undefined
let privy: PrivyClient | undefined

function privyClient(): PrivyClient {
  if (privy) return privy
  const env = getEnv()
  if (!env.PRIVY_APP_ID || !env.PRIVY_APP_SECRET) throw new Error('PRIVY_APP_ID and PRIVY_APP_SECRET are required')
  privy = new PrivyClient({ appId: env.PRIVY_APP_ID, appSecret: env.PRIVY_APP_SECRET })
  return privy
}

function identityProvider(): IdentityProvider {
  return getEnv().AUTH_PROVIDER === 'fake' ? new FakeIdentityProvider() : new PrivyIdentityProvider(privyClient())
}

function walletService(): WalletService {
  const env = getEnv()
  if (env.WALLET_PROVIDER === 'fake') return new FakeWalletService()
  if (!env.PRIVY_SIGNER_ID || !env.PRIVY_POLICY_ID) throw new Error('PRIVY_SIGNER_ID and PRIVY_POLICY_ID are required')
  return new PrivyWalletService(privyClient(), { signerId: env.PRIVY_SIGNER_ID, policyId: env.PRIVY_POLICY_ID })
}

export function appDeps(): AppDeps {
  if (cached) return cached
  const env = getEnv()
  const now = () => Math.floor(Date.now() / 1000)
  const db = getDb()
  const origin = companyIdFromOrigin(env.PUBLIC_ORIGIN)
  cached = {
    db,
    publicOrigin: origin,
    companyId: origin,
    keys: new AgentKeyResolver(withTestOverrides(safeFetchJson, env.POPPY_TEST_CLIENT_OVERRIDES), now),
    delegationCache: new DelegationCache(),
    tokens: new PgAccessTokenStore(db),
    identity: identityProvider(),
    wallets: walletService(),
    hmacKeys: env.IDENTITY_HMAC_KEYS,
    now,
  }
  return cached
}
