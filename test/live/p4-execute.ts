// P4 live check (design §15 P4 "실연동 1회"): one real sponsored execution through the service code
// path — joinQuest → PrivyExecutor → Base Sepolia RPC → receipt verification → ledger — then a
// reference lookup and an idempotent re-join. The database is an in-memory PGlite; the account
// points at the P1 spike wallet (SPIKE_WALLET_ID), whose signer is ours with the quest policy.
//
//   NODE_EXTRA_CA_CERTS=... pnpm live:execute [mock-swap|mint-badge]
//
// Sends one testnet transaction (gas sponsored). Prints ids, hashes and statuses only, never keys.

import { mkdirSync, writeFileSync } from 'node:fs'

import { PGlite } from '@electric-sql/pglite'
import { PrivyClient } from '@privy-io/node'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { getAddress } from 'viem'

import { QUESTS } from '../../config/quests'

import { contractsFromEnv } from '@/server/chain/contracts'
import { PrivyExecutor } from '@/server/chain/executor'
import { RpcChainReader } from '@/server/chain/reader'
import type { Db } from '@/server/db/client'
import * as schema from '@/server/db/schema'
import { joinQuest } from '@/server/quests/participation'
import { reconcileParticipation, type ExecutionDeps } from '@/server/quests/reconcile'
import { syncQuests } from '@/server/quests/sync'

import { loadEnvFile, requireEnv } from './spike/env-file'

loadEnvFile()

async function main() {
  const questId = process.argv[2] ?? 'mock-swap'
  const def = QUESTS.find((q) => q.id === questId && q.kind === 'onchain')
  if (!def) throw new Error(`not an on-chain quest: ${questId}`)

  const pg = new PGlite()
  const db = drizzle(pg, { schema }) as unknown as Db
  await migrate(drizzle(pg, { schema }), { migrationsFolder: 'drizzle' })
  await syncQuests(db, [{ ...def, status: 'active', startsAt: '2025-01-01T00:00:00Z' }], new Date())

  const walletId = requireEnv('SPIKE_WALLET_ID')
  const walletAddress = getAddress(requireEnv('SPIKE_WALLET_ADDRESS'))
  const [subject] = await db.insert(schema.subjects).values({ handle: 'quester-LIVE' }).returning()
  const [account] = await db
    .insert(schema.accounts)
    .values({
      subjectId: subject.id,
      privyUserId: 'live-spike',
      walletId,
      walletAddress,
      signerState: 'active',
      signerCheckedAt: new Date(),
      referralCode: 'LIVEP4X1',
    })
    .returning()

  const appId = requireEnv('PRIVY_APP_ID')
  const appSecret = requireEnv('PRIVY_APP_SECRET')
  const authorizationPrivateKey = requireEnv('PRIVY_AUTHORIZATION_PRIVATE_KEY')
  const executor = new PrivyExecutor(new PrivyClient({ appId, appSecret, maxRetries: 0, timeout: 20_000 }), {
    appId,
    appSecret,
    authorizationPrivateKey,
  })
  const rpcUrl = process.env.RPC_URL || 'https://sepolia.base.org'
  const deps: ExecutionDeps = {
    db,
    // The spike wallet is app-owned, so there is no Privy user to look up; the signer was checked in P1.
    wallets: { findUserWallet: async () => ({ walletId, address: walletAddress, signerState: 'active' }) },
    executor,
    chain: new RpcChainReader([rpcUrl]),
    contracts: contractsFromEnv({
      BADGE_CONTRACT_ADDRESS: requireEnv('BADGE_CONTRACT_ADDRESS'),
      MOCK_DEX_CONTRACT_ADDRESS: requireEnv('MOCK_DEX_CONTRACT_ADDRESS'),
      ENTRYPOINT_ADDRESS: process.env.ENTRYPOINT_ADDRESS || undefined,
    }),
    gasEstimateWei: 10_000_000_000_000n,
    confirmWait: { totalMs: 15_000, intervalMs: 2_000 },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    onSignerRefused: async () => console.error('[live] signer refused by Privy'),
    now: () => Math.floor(Date.now() / 1000),
  }

  const started = Date.now()
  const { participation: first } = await joinQuest(deps, { accountId: account.id, questId, via: 'agent' })
  let p = first
  for (let i = 0; i < 30 && (p.status === 'requested' || p.status === 'submitted'); i++) {
    await deps.sleep(3_000)
    p = (await reconcileParticipation(deps, p.id)) ?? p
  }
  const elapsedMs = Date.now() - started

  const reference = `${p.id}:${p.attempt}`
  const found = await executor.findByReference(reference)
  const again = await joinQuest(deps, { accountId: account.id, questId, via: 'agent' })
  const [quest] = await db.select().from(schema.quests).where(eq(schema.quests.id, questId))
  const ledger = await db.select().from(schema.pointsLedger)

  const result = {
    at: new Date().toISOString(),
    questId,
    wallet: walletAddress,
    status: p.status,
    failureCode: p.failureCode,
    attempt: p.attempt,
    privyTransactionId: p.privyTransactionId,
    userOpHash: p.userOpHash,
    txHash: p.txHash,
    gasCostWei: p.gasCostWei,
    elapsedMs,
    referenceLookup: found ? { id: found.id, status: found.status, sameTx: found.id === p.privyTransactionId } : null,
    rejoin: { sameParticipation: again.participation.id === p.id, status: again.participation.status, started: again.started },
    quest: { rewardReservedPoints: quest.rewardReservedPoints, rewardPaidPoints: quest.rewardPaidPoints, gasSpentWei: quest.gasSpentWei },
    ledger: ledger.map((l) => ({ delta: l.delta, sourceType: l.sourceType })),
  }
  mkdirSync('test/live/spike/results', { recursive: true })
  writeFileSync(`test/live/spike/results/p4-execute-${Date.now()}.json`, JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result, null, 2))
  await pg.close()
  if (p.status !== 'confirmed') process.exitCode = 1
}

main().catch((err) => {
  console.error('[live] p4 execute failed', err)
  process.exit(1)
})
