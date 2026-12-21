import { parseEnv } from 'node:util'

import { beforeAll, describe, expect, it } from 'vitest'

import { matchRedirectUri } from '@/server/oauth/client'
import { AgentKeyResolver } from '@/server/poppy/agentKeys'

import { FakeAgent } from '../fake-agent/agent'
import { checkClientId, envFileText, LEVEL3_OPTIONS, loadAgentEnv, type AgentEnv } from '../fake-agent/level3'

// Level 3 fake agent setup (design §13.2): what `fake-agent:keys` publishes must pass the server's
// client metadata checks at a GitHub Pages project path, and the private key file must load back.

const CLIENT_ID = 'https://operator.github.io/aq-fake-agent/agent.json'

let agent: FakeAgent
let keys: AgentEnv['keys']
beforeAll(async () => {
  agent = await FakeAgent.create(LEVEL3_OPTIONS(CLIENT_ID))
  keys = (await agent.exportKeys()) as AgentEnv['keys']
})

describe('level 3 published documents', () => {
  it('puts jwks.json next to agent.json under the project path', () => {
    expect(agent.jwksUri).toBe('https://operator.github.io/aq-fake-agent/jwks.json')
    expect(agent.metadata()).toMatchObject({ client_id: CLIENT_ID, jwks_uri: agent.jwksUri, token_endpoint_auth_method: 'private_key_jwt' })
  })

  it('passes the server metadata checks and serves only public key material', async () => {
    const resolver = new AgentKeyResolver(agent.fetchJson)
    const doc = await resolver.document(CLIENT_ID)
    expect(doc.jwksUri).toBe(agent.jwksUri)
    const key = await resolver.key(CLIENT_ID, agent.rootKid)
    expect(key).not.toHaveProperty('d')
  })

  it('registers a loopback redirect that matches any port', () => {
    expect(agent.metadata().redirect_uris).toEqual(['http://127.0.0.1/callback'])
    expect(matchRedirectUri(CLIENT_ID, ['http://127.0.0.1/callback'], 'http://127.0.0.1:47123/callback')).toBe('http://127.0.0.1/callback')
  })
})

describe('checkClientId', () => {
  it('accepts an https .json URL', () => {
    expect(checkClientId(CLIENT_ID)).toBe(CLIENT_ID)
  })

  it.each([
    ['http', 'http://operator.github.io/aq-fake-agent/agent.json', /https/],
    ['a query', `${CLIENT_ID}?v=1`, /query/],
    ['a fragment', `${CLIENT_ID}#x`, /fragment/],
    ['credentials', 'https://u:p@operator.github.io/agent.json', /credentials/],
    ['a non-json path', 'https://operator.github.io/aq-fake-agent/', /\.json/],
    ['not a URL', 'operator.github.io/agent.json', /not a URL/],
  ])('refuses %s', (_, raw, message) => {
    expect(() => checkClientId(raw)).toThrow(message)
  })
})

describe('.env.fake-agent', () => {
  it('round-trips through the dotenv parser and restores the same agent', async () => {
    const env = parseEnv(envFileText(CLIENT_ID, keys))
    const loaded = loadAgentEnv(env)
    expect(loaded.clientId).toBe(CLIENT_ID)
    const restored = await FakeAgent.restore(LEVEL3_OPTIONS(loaded.clientId), loaded.keys)
    expect(restored.jwks()).toEqual(agent.jwks())
  })

  it('refuses missing, malformed or public-only keys and a bad client id', () => {
    const good = JSON.stringify(keys)
    const pub = (k: object) => Object.fromEntries(Object.entries(k).filter(([m]) => m !== 'd'))
    expect(() => loadAgentEnv({ FAKE_AGENT_CLIENT_ID: CLIENT_ID })).toThrow(/not set/)
    expect(() => loadAgentEnv({ FAKE_AGENT_PRIVATE_JWK: good })).toThrow(/not set/)
    expect(() => loadAgentEnv({ FAKE_AGENT_CLIENT_ID: CLIENT_ID, FAKE_AGENT_PRIVATE_JWK: '{nope' })).toThrow(/not JSON/)
    expect(() =>
      loadAgentEnv({ FAKE_AGENT_CLIENT_ID: CLIENT_ID, FAKE_AGENT_PRIVATE_JWK: JSON.stringify({ root: pub(keys.root), delegated: keys.delegated }) }),
    ).toThrow(/private/)
    expect(() =>
      loadAgentEnv({ FAKE_AGENT_CLIENT_ID: CLIENT_ID, FAKE_AGENT_PRIVATE_JWK: JSON.stringify({ root: keys.root, delegated: pub(keys.delegated) }) }),
    ).toThrow(/private/)
    expect(() => loadAgentEnv({ FAKE_AGENT_CLIENT_ID: 'http://x.example/agent.json', FAKE_AGENT_PRIVATE_JWK: good })).toThrow(/https/)
  })
})
