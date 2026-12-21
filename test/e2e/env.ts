// Shared settings of the level 2 run (design §13.2): the runner and the Playwright specs agree on
// these. Nothing here is a real secret: test keys, a throwaway in-memory database.

import { resolve } from 'node:path'

export const E2E_PORT = 3100
export const E2E_ORIGIN = `http://localhost:${E2E_PORT}`
export const E2E_DB_PORT = 54329
/** Anvil with Base Sepolia's chain id (design §13.1 level 2): quests execute on it. */
export const ANVIL_PORT = 8547
export const ANVIL_URL = `http://127.0.0.1:${ANVIL_PORT}`
// Playwright loads this as CommonJS, so paths are from the repository root (its working directory).
export const STATE_DIR = `${resolve('test/e2e/.state')}/`
export const AGENT_KEYS_FILE = `${STATE_DIR}agent-keys.json`
/** Addresses the runner deployed on Anvil, for the specs to read the chain. */
export const CONTRACTS_FILE = `${STATE_DIR}contracts.json`
export const AGENT_OPTIONS = {
  clientId: 'https://fake-agent.test/agent.json',
  clientName: 'Fake Agent',
  redirectUris: ['http://127.0.0.1/callback'],
}
/** The loopback port the fake agent "listens" on; any port matches the registered URI (RFC 8252). */
export const CALLBACK = 'http://127.0.0.1:47123/callback'
