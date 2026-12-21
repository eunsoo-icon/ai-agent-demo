// `pnpm fake-agent:keys` (design §13.2 level 3): makes the fake agent's keys and the two public
// files to publish on GitHub Pages. The private keys go only to .env.fake-agent (gitignored, 0600);
// nothing private is printed.
//
//   pnpm fake-agent:keys --client-id https://<account>.github.io/aq-fake-agent/agent.json
//   pnpm fake-agent:keys --public-only     # rewrite the public files from .env.fake-agent
//   pnpm fake-agent:keys --client-id ... --force   # new keys (rotation); republish afterwards

import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { calculateJwkThumbprint } from 'jose'

import { FakeAgent } from './agent'
import { checkClientId, ENV_FILE, envFileText, LEVEL3_OPTIONS, loadAgentEnv, PAGES_DIR } from './level3'

const { values } = parseArgs({
  options: {
    'client-id': { type: 'string' },
    'public-only': { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
  },
})

async function main() {
  let agent: FakeAgent
  if (values['public-only']) {
    const loaded = loadAgentEnv()
    agent = await FakeAgent.restore(LEVEL3_OPTIONS(loaded.clientId), loaded.keys)
  } else {
    if (!values['client-id']) throw new Error('--client-id is required (the URL agent.json will be published at)')
    if (existsSync(ENV_FILE) && !values.force) {
      throw new Error(`${ENV_FILE} exists. Use --public-only to rewrite the public files, or --force to make new keys`)
    }
    const clientId = checkClientId(values['client-id'])
    agent = await FakeAgent.create(LEVEL3_OPTIONS(clientId))
    writeFileSync(ENV_FILE, envFileText(clientId, await agent.exportKeys()), { mode: 0o600 })
    chmodSync(ENV_FILE, 0o600)
    console.log(`[fake-agent] wrote private keys to ${ENV_FILE}`)
  }

  mkdirSync(PAGES_DIR, { recursive: true })
  writeFileSync(resolve(PAGES_DIR, 'agent.json'), `${JSON.stringify(agent.metadata(), null, 2)}\n`)
  writeFileSync(resolve(PAGES_DIR, 'jwks.json'), `${JSON.stringify(agent.jwks(), null, 2)}\n`)
  writeFileSync(resolve(PAGES_DIR, '.nojekyll'), '')
  const thumb = await calculateJwkThumbprint(agent.rootPublicJwk, 'sha256')
  console.log(`[fake-agent] wrote public files to ${PAGES_DIR}/ (agent.json, jwks.json, .nojekyll)`)
  console.log(`[fake-agent] client_id ${agent.clientId}`)
  console.log(`[fake-agent] jwks_uri  ${agent.jwksUri}`)
  console.log(`[fake-agent] root key thumbprint ${thumb}`)
  console.log('[fake-agent] next: publish those files so both URLs above serve them, then run pnpm fake-agent:live')
}

main().catch((err: unknown) => {
  console.error(`[fake-agent] ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
