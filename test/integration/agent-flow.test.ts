import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { QuestDefinition } from '../../config/quests'

import { syncQuests } from '@/server/quests/sync'

import { discover, FakeAgent } from '../fake-agent/agent'
import { createTestApp, ORIGIN, type TestApp } from '../helpers/app'

// SC-02 (part, P2): the fake agent discovers the service and lists quests, signed out, through the
// same handlers the Next routes call (design §13.2 level 1, §15 P2 completion condition).

const NOW = Math.floor(new Date('2027-02-01T00:00:00Z').getTime() / 1000)

const ACTIVE: QuestDefinition = {
  id: 'mint-badge',
  kind: 'onchain',
  status: 'active',
  startsAt: '2027-01-01T00:00:00Z',
  endsAt: null,
  rewardPoints: 10,
  rewardCapPoints: 1000,
  template: 'badge-mint-v1',
  gasBudgetWei: '1000000000000000',
  title: { ko: '배지 받기', en: 'Mint the badge' },
  description: { ko: '설명', en: 'Mint a free badge.' },
}

let agent: FakeAgent
let app: TestApp

beforeEach(async () => {
  agent = await FakeAgent.create()
  agent.now = () => NOW
  app = await createTestApp(agent.fetchJson, { now: NOW })
  await syncQuests(app.deps.db, [ACTIVE, { ...ACTIVE, id: 'draft-one', status: 'draft' }], new Date(NOW * 1000))
})

afterEach(async () => {
  await app.close()
})

describe('fake agent, signed out', () => {
  it('discovers the service, reads the OpenAPI document and lists quests', async () => {
    const d = await discover(app.fetch, ORIGIN)
    expect(d.companyId).toBe(ORIGIN)

    const spec = (await (await app.fetch(new Request(d.openapiUrl))).json()) as { servers: Array<{ url: string }>; paths: Record<string, unknown> }
    const base = spec.servers[0].url
    expect(Object.keys(spec.paths)).toContain('/quests')

    const res = await app.fetch(await agent.request(`${base}/quests`, d.companyId, { sid: 'flow-1', userId: 'user-1' }))
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('private, max-age=0')
    const body = (await res.json()) as { quests: Array<{ id: string; joinable: boolean }> }
    expect(body.quests.map((q) => q.id)).toEqual(['mint-badge'])
    expect(body.quests[0].joinable).toBe(true)

    const one = await app.fetch(await agent.request(`${base}/quests/mint-badge`, d.companyId, { sid: 'flow-1', userId: 'user-1' }))
    expect(((await one.json()) as { title: string }).title).toBe('Mint the badge')
  })

  it('also answers callers without a Session header (spec §1.1)', async () => {
    const res = await app.fetch(new Request(`${ORIGIN}/api/v1/quests`))
    expect(res.status).toBe(200)
  })

  it('reports a bad Session header as invalid_session with HTTP 400', async () => {
    const res = await app.fetch(await agent.request(`${ORIGIN}/api/v1/quests`, 'https://wrong.example'))
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: 'invalid_session' })
  })

  it('reports a replayed request as invalid_session', async () => {
    const req = await agent.request(`${ORIGIN}/api/v1/quests`, ORIGIN, { jti: 'once' })
    expect((await app.fetch(req.clone())).status).toBe(200)
    expect((await app.fetch(req)).status).toBe(400)
  })

  it('reports a missing Poppy-Version as version_unsupported', async () => {
    const res = await app.fetch(await agent.request(`${ORIGIN}/api/v1/quests`, ORIGIN, { version: null }))
    expect(await res.json()).toMatchObject({ error: 'version_unsupported' })
  })

  it('answers an unknown or draft quest with 404 quest_not_found', async () => {
    for (const id of ['nope', 'draft-one', 'BAD%20ID']) {
      const res = await app.fetch(new Request(`${ORIGIN}/api/v1/quests/${id}`))
      expect(res.status).toBe(404)
      expect(await res.json()).toMatchObject({ error: 'quest_not_found' })
    }
  })
})

describe('discovery document', () => {
  it('names the serving host as organization.domain and publishes the auth block (design §3.1)', async () => {
    const res = await app.fetch(new Request(`${ORIGIN}/.well-known/poppy.json`))
    expect(res.headers.get('cache-control')).toBe('public, max-age=300')
    const hint = (changes: string, personal_data: boolean) => ({ changes, personal_data })
    expect(await res.json()).toEqual({
      protocol_version: '1.0',
      organization: { name: 'agent-quest', domain: 'quest.example' },
      auth: {
        scopes: {
          'quests:read': expect.stringMatching(/^See your quest progress/),
          'quests:execute': expect.stringMatching(/cannot be undone\.$/),
          'profile:read': expect.stringMatching(/^See your wallet address/),
          'profile:write': expect.stringMatching(/^Apply a friend's referral code/),
          'wallet:read': expect.stringMatching(/Cannot move anything\.$/),
        },
        scope_hints: {
          'quests:read': hint('none', false),
          'quests:execute': hint('irreversible', false),
          'profile:read': hint('none', true),
          'profile:write': hint('irreversible', false),
          'wallet:read': hint('none', true),
        },
      },
      apis: [
        {
          type: 'openapi',
          url: 'https://quest.example/api/v1/openapi.json',
          description: 'Testnet quests: list quests, sign in, and see your wallet and points. Points have no cash value.',
        },
      ],
    })
  })

  it('is not served on another host, e.g. a preview deployment', async () => {
    const res = await app.fetch(new Request(`${ORIGIN}/.well-known/poppy.json`, { headers: { host: 'agent-quest-git-x.vercel.app' } }))
    expect(res.status).toBe(404)
  })

  it('keeps a non-443 port in the domain', async () => {
    const local = await createTestApp(agent.fetchJson, { origin: 'http://localhost:3000' })
    try {
      const res = await local.fetch(new Request('http://localhost:3000/.well-known/poppy.json'))
      expect(((await res.json()) as { organization: { domain: string } }).organization.domain).toBe('localhost:3000')
    } finally {
      await local.close()
    }
  })

  it('publishes protected resource and authorization server metadata together (spec §3.2)', async () => {
    const pr = await app.fetch(new Request(`${ORIGIN}/.well-known/oauth-protected-resource`))
    expect(pr.status).toBe(200)
    expect(await pr.json()).toEqual({
      resource: ORIGIN,
      authorization_servers: [ORIGIN],
      scopes_supported: ['quests:read', 'quests:execute', 'profile:read', 'profile:write', 'wallet:read'],
      bearer_methods_supported: ['header'],
    })
    const as = (await (await app.fetch(new Request(`${ORIGIN}/.well-known/oauth-authorization-server`))).json()) as Record<string, unknown>
    expect(as.issuer).toBe(ORIGIN)
    expect(as.protected_resources).toEqual([ORIGIN])
    expect(as.authorization_response_iss_parameter_supported).toBe(true)
    expect(as.token_endpoint_auth_signing_alg_values_supported).toEqual(['ES256', 'PS384'])
    // We offer neither, so they must not be advertised (spec §4.2, §4.5).
    expect(as).not.toHaveProperty('dpop_signing_alg_values_supported')
    expect(as).not.toHaveProperty('pushed_authorization_request_endpoint')
  })

  it('serves the metadata documents only on the public host', async () => {
    for (const path of ['oauth-protected-resource', 'oauth-authorization-server']) {
      const res = await app.fetch(new Request(`${ORIGIN}/.well-known/${path}`, { headers: { host: 'preview.vercel.app' } }))
      expect(res.status).toBe(404)
    }
  })
})
