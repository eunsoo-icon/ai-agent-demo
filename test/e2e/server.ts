// Level 2 runner (design §13.2): an in-memory Postgres (PGlite over the wire protocol), the fake
// agent's metadata as local fixtures, Anvil with the quest contracts, and `next dev` with fake
// sign-in and fake wallets. Run by Playwright's webServer; stops everything on SIGINT/SIGTERM.

import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'

import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { createPublicClient, createWalletClient, defineChain, http, type Abi, type Address, type Hex } from 'viem'

import type { QuestDefinition } from '../../config/quests'

import type { Db } from '@/server/db/client'
import * as schema from '@/server/db/schema'
import { syncQuests } from '@/server/quests/sync'

import { FakeAgent } from '../fake-agent/agent'

import { AGENT_KEYS_FILE, AGENT_OPTIONS, ANVIL_PORT, ANVIL_URL, CONTRACTS_FILE, E2E_DB_PORT, E2E_ORIGIN, E2E_PORT, STATE_DIR } from './env'

const ROOT = `${process.cwd()}/`

const QUESTS: QuestDefinition[] = [
  {
    id: 'signup',
    kind: 'signup',
    status: 'active',
    startsAt: '2025-01-01T00:00:00Z', // before the real clock: the dev server uses Date.now()
    endsAt: null,
    rewardPoints: 100,
    rewardCapPoints: 100_000,
    template: null,
    gasBudgetWei: '0',
    title: { ko: '가입하기', en: 'Sign up' },
    description: { ko: '가입합니다.', en: 'Sign up.' },
  },
  {
    id: 'mint-badge',
    kind: 'onchain',
    status: 'active',
    startsAt: '2025-01-01T00:00:00Z',
    endsAt: null,
    rewardPoints: 100,
    rewardCapPoints: 100_000,
    template: 'badge-mint-v1',
    gasBudgetWei: '10000000000000000',
    title: { ko: '배지 민팅', en: 'Mint the badge' },
    description: { ko: '배지를 민팅합니다.', en: 'Mint the badge.' },
  },
  {
    id: 'mock-swap',
    kind: 'onchain',
    status: 'active',
    startsAt: '2025-01-01T00:00:00Z',
    endsAt: null,
    rewardPoints: 150,
    rewardCapPoints: 150_000,
    template: 'mock-dex-swap-v1',
    gasBudgetWei: '10000000000000000',
    title: { ko: '모의 스왑', en: 'Mock swap' },
    description: { ko: '모의 DEX 에서 스왑합니다.', en: 'Swap on the mock DEX.' },
  },
  {
    id: 'referral',
    kind: 'referral',
    status: 'active',
    startsAt: '2025-01-01T00:00:00Z',
    endsAt: null,
    rewardPoints: 50,
    rewardCapPoints: 50_000,
    template: null,
    gasBudgetWei: '0',
    title: { ko: '친구 추천', en: 'Invite a friend' },
    description: { ko: '친구가 내 코드로 가입해 첫 퀘스트를 완료합니다.', en: 'A friend signs up with your code and completes a quest.' },
    referral: { maxRewardedPerReferrer: 10 },
  },
]

const FOUNDRY = `${homedir()}/.foundry/bin/`
let anvilProcess: ChildProcess | undefined
const anvilChain = defineChain({
  id: 84532,
  name: 'anvil-base-sepolia',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [ANVIL_URL] } },
})

/** Anvil with Base Sepolia's chain id, so templates and env checks see the chain they expect. */
async function startAnvil(): Promise<ChildProcess> {
  const bin = existsSync(`${FOUNDRY}anvil`) ? `${FOUNDRY}anvil` : 'anvil'
  const anvil = spawn(bin, ['--port', String(ANVIL_PORT), '--chain-id', '84532', '--silent'], { stdio: 'inherit' })
  const client = createPublicClient({ chain: anvilChain, transport: http(ANVIL_URL) })
  for (let i = 0; i < 50; i++) {
    if (anvil.exitCode !== null) throw new Error(`anvil exited with ${anvil.exitCode} (is Foundry installed?)`)
    if (await client.getChainId().then(() => true, () => false)) return (anvilProcess = anvil)
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error('anvil did not start')
}

/**
 * Deploys the quest contracts from `forge build` output with Anvil's first (unlocked) account. Not
 * `forge script --broadcast`: with chain id 84532 it would overwrite the testnet deployment record.
 */
async function deployContracts(): Promise<{ badge: Address; mockDex: Address }> {
  const forge = existsSync(`${FOUNDRY}forge`) ? `${FOUNDRY}forge` : 'forge'
  execFileSync(forge, ['build', '--quiet'], { cwd: `${ROOT}contracts`, stdio: 'inherit' })
  const pub = createPublicClient({ chain: anvilChain, transport: http(ANVIL_URL) })
  const wallet = createWalletClient({ chain: anvilChain, transport: http(ANVIL_URL) })
  const [deployer] = await wallet.getAddresses()
  const deploy = async (name: string): Promise<Address> => {
    const artifact = JSON.parse(readFileSync(`${ROOT}contracts/out/${name}.sol/${name}.json`, 'utf8')) as {
      abi: Abi
      bytecode: { object: Hex }
    }
    const hash = await wallet.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode.object, account: deployer })
    const receipt = await pub.waitForTransactionReceipt({ hash })
    if (!receipt.contractAddress) throw new Error(`${name} was not deployed`)
    return receipt.contractAddress
  }
  return { badge: await deploy('AgentQuestBadge'), mockDex: await deploy('MockPartnerDex') }
}

async function main() {
  mkdirSync(STATE_DIR, { recursive: true })

  const anvil = await startAnvil()
  const contracts = await deployContracts()
  writeFileSync(CONTRACTS_FILE, JSON.stringify(contracts))

  const pg = new PGlite()
  const db = drizzle(pg, { schema })
  await migrate(db, { migrationsFolder: `${ROOT}drizzle` })
  await syncQuests(db as unknown as Db, QUESTS, new Date())
  // Next dev keeps separate module instances (and pools) for pages and route handlers. The socket
  // server serializes queries and keeps an open transaction to its own connection, so this is safe.
  const socket = new PGLiteSocketServer({ db: pg, port: E2E_DB_PORT, host: '127.0.0.1', maxConnections: 20 })
  await socket.start()

  const agent = await FakeAgent.create(AGENT_OPTIONS)
  const metadataFile = `${STATE_DIR}agent.json`
  const jwksFile = `${STATE_DIR}jwks.json`
  writeFileSync(metadataFile, JSON.stringify(agent.metadata()))
  writeFileSync(jwksFile, JSON.stringify(agent.jwks()))
  writeFileSync(AGENT_KEYS_FILE, JSON.stringify(await agent.exportKeys()))

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'development',
    PUBLIC_ORIGIN: E2E_ORIGIN,
    DATABASE_URL: `postgresql://postgres:postgres@127.0.0.1:${E2E_DB_PORT}/postgres?sslmode=disable`,
    // E2E_AUTH_PROVIDER=privy: a manual smoke run of the real Privy SDK (PRIVY_APP_ID from .env.local).
    AUTH_PROVIDER: process.env.E2E_AUTH_PROVIDER === 'privy' ? 'privy' : 'fake',
    WALLET_PROVIDER: 'fake',
    ANVIL_RPC_URL: ANVIL_URL,
    BADGE_CONTRACT_ADDRESS: contracts.badge,
    MOCK_DEX_CONTRACT_ADDRESS: contracts.mockDex,
    POPPY_TEST_CLIENT_OVERRIDES: JSON.stringify({ [agent.clientId]: metadataFile, [agent.jwksUri]: jwksFile }),
    IDENTITY_HMAC_KEYS: `1:${Buffer.alloc(32, 9).toString('base64')}`,
    NEXT_TELEMETRY_DISABLED: '1',
  }
  const next = spawn('pnpm', ['exec', 'next', 'dev', '--port', String(E2E_PORT)], { cwd: ROOT, env, stdio: 'inherit' })

  const stop = async () => {
    next.kill('SIGTERM')
    anvil.kill('SIGTERM')
    await socket.stop()
    await pg.close()
    process.exit(0)
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  next.on('exit', (code) => {
    console.error(`[e2e] next dev exited with ${code}`)
    anvil.kill('SIGTERM')
    process.exit(code ?? 1)
  })
}

main().catch((err) => {
  console.error('[e2e] runner failed', err)
  anvilProcess?.kill('SIGTERM')
  process.exit(1)
})
