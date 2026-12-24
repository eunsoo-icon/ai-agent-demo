import 'server-only'

import { PrivyClient } from '@privy-io/node'
import { getAddress } from 'viem'

import { LIMITS } from '../../config/limits'

import { FakeIdentityProvider, PrivyIdentityProvider, type IdentityProvider } from '@/server/auth/identity'
import { AnvilExecutor } from '@/server/chain/anvilExecutor'
import { contractsFromEnv } from '@/server/chain/contracts'
import { PrivyExecutor, type TxExecutor } from '@/server/chain/executor'
import { RpcChainReader, type ChainReader } from '@/server/chain/reader'
import { getEnv, type Env } from '@/server/config/env'
import { companyIdFromOrigin } from '@/server/config/public'
import { getDb } from '@/server/db/client'
import type { WalletApiDeps } from '@/server/api/wallet'
import type { ConsentDeps } from '@/server/oauth/consent'
import { PgAccessTokenStore } from '@/server/oauth/tokens'
import { AgentKeyResolver } from '@/server/poppy/agentKeys'
import type { PoppyDeps } from '@/server/poppy/request'
import { safeFetchJson, withTestOverrides } from '@/server/poppy/safeFetch'
import { DelegationCache } from '@/server/poppy/session'
import { enforce } from '@/server/ratelimit/limiter'
import type { CronDeps } from '@/server/ops/cron'
import type { WebhookDeps } from '@/server/ops/webhook'
import type { ExecutionDeps } from '@/server/quests/reconcile'
import { publicKeyOf, watchSignerQuorum, type QuorumExpectation, type QuorumSource } from '@/server/wallet/quorum-watch'
import { FakeBalanceSource, PrivyBalanceSource, RpcBadgeSource } from '@/server/wallet/balance-sources'
import { BalanceService, type BalanceSource } from '@/server/wallet/balances'
import { FakeWalletService, PrivyWalletService, type WalletService } from '@/server/wallet/service'

// Dependencies for route handlers and Server Actions in the running app. Tests build their own
// (PGlite, in-memory client metadata, fake identity and wallet) and call the same functions.

export type AppDeps = PoppyDeps & ConsentDeps & WalletApiDeps & { publicOrigin: string }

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
  const env = getEnv()
  if (env.AUTH_PROVIDER === 'fake') return new FakeIdentityProvider()
  if (!env.PRIVY_APP_ID) throw new Error('PRIVY_APP_ID is required')
  return new PrivyIdentityProvider(privyClient(), env.PRIVY_APP_ID)
}

function walletService(): WalletService {
  const env = getEnv()
  if (env.WALLET_PROVIDER === 'fake') return new FakeWalletService()
  if (!env.PRIVY_SIGNER_ID || !env.PRIVY_POLICY_ID) throw new Error('PRIVY_SIGNER_ID and PRIVY_POLICY_ID are required')
  return new PrivyWalletService(privyClient(), { signerId: env.PRIVY_SIGNER_ID, policyId: env.PRIVY_POLICY_ID })
}

function walletBalanceSource(env: Env): BalanceSource {
  if (env.WALLET_PROVIDER === 'fake') return new FakeBalanceSource(env.ANVIL_RPC_URL)
  if (!env.PRIVY_APP_ID || !env.PRIVY_APP_SECRET) throw new Error('PRIVY_APP_ID and PRIVY_APP_SECRET are required')
  return new PrivyBalanceSource({ appId: env.PRIVY_APP_ID, appSecret: env.PRIVY_APP_SECRET })
}

function balanceService(db: AppDeps['db'], now: () => number): BalanceService {
  const env = getEnv()
  const badgeRpcUrls = env.ANVIL_RPC_URL ? [env.ANVIL_RPC_URL] : rpcUrls(env)
  return new BalanceService({
    sources: [walletBalanceSource(env), new RpcBadgeSource(badgeRpcUrls, env.BADGE_CONTRACT_ADDRESS)],
    now,
    limit: (accountId) => enforce(db, LIMITS.balancesPerAccount, accountId, now()),
  })
}

const rpcUrls = (env: Env) => [env.RPC_URL, ...(env.RPC_URL_FALLBACK ? [env.RPC_URL_FALLBACK] : [])]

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
    balances: balanceService(db, now),
    badgeAddress: env.BADGE_CONTRACT_ADDRESS ? getAddress(env.BADGE_CONTRACT_ADDRESS) : null,
    hmacKeys: env.IDENTITY_HMAC_KEYS,
    now,
  }
  return cached
}

/** Default pre-submit gas reservation when GAS_ESTIMATE_WEI is unset: 0.00001 ETH (design §6.6). */
export const DEFAULT_GAS_ESTIMATE_WEI = 10_000_000_000_000n

export type ExecutionAppDeps = AppDeps & ExecutionDeps & WebhookDeps & CronDeps

let execution: ExecutionAppDeps | undefined

function quorumWatch(): { source: QuorumSource; expect: QuorumExpectation } | null {
  const env = getEnv()
  if (env.ANVIL_RPC_URL || !env.PRIVY_SIGNER_ID || !env.PRIVY_AUTHORIZATION_PRIVATE_KEY) return null
  const signerId = env.PRIVY_SIGNER_ID
  return {
    source: { getSignerQuorum: () => privyClient().keyQuorums().get(signerId) },
    expect: { current: publicKeyOf(env.PRIVY_AUTHORIZATION_PRIVATE_KEY), rotation: env.PRIVY_SIGNER_ROTATION_PUBLIC_KEY },
  }
}

function executorAndChain(): { executor: TxExecutor; chain: ChainReader } {
  const env = getEnv()
  if (env.ANVIL_RPC_URL) return { executor: new AnvilExecutor(env.ANVIL_RPC_URL), chain: new RpcChainReader([env.ANVIL_RPC_URL]) }
  if (env.WALLET_PROVIDER === 'fake') throw new Error('WALLET_PROVIDER=fake executes only on a local chain: set ANVIL_RPC_URL')
  if (!env.PRIVY_APP_ID || !env.PRIVY_APP_SECRET || !env.PRIVY_AUTHORIZATION_PRIVATE_KEY) {
    throw new Error('PRIVY_APP_ID, PRIVY_APP_SECRET and PRIVY_AUTHORIZATION_PRIVATE_KEY are required for quest execution')
  }
  // Its own client without automatic retries: the idempotency key makes our own retries safe.
  const client = new PrivyClient({ appId: env.PRIVY_APP_ID, appSecret: env.PRIVY_APP_SECRET, maxRetries: 0, timeout: 20_000 })
  return {
    executor: new PrivyExecutor(client, {
      appId: env.PRIVY_APP_ID,
      appSecret: env.PRIVY_APP_SECRET,
      authorizationPrivateKey: env.PRIVY_AUTHORIZATION_PRIVATE_KEY,
    }),
    chain: new RpcChainReader(rpcUrls(env)),
  }
}

/**
 * Dependencies for quest execution, built on first use so pages that never execute work without
 * contract addresses or signer keys.
 */
export function executionDeps(): ExecutionAppDeps {
  if (execution) return execution
  const env = getEnv()
  const base = appDeps()
  const quorum = quorumWatch()
  execution = {
    ...base,
    ...executorAndChain(),
    contracts: contractsFromEnv(env),
    gasEstimateWei: env.GAS_ESTIMATE_WEI ?? DEFAULT_GAS_ESTIMATE_WEI,
    confirmWait: { totalMs: 15_000, intervalMs: 2_000 },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    onSignerRefused: async () => {
      if (quorum) await watchSignerQuorum(base.db, quorum.source, quorum.expect, new Date())
    },
    webhookSecret: env.PRIVY_WEBHOOK_SECRET,
    cronSecret: env.CRON_SECRET,
    quorum,
  }
  return execution
}
