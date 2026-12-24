import { describe, expect, it } from 'vitest'

import { buildOpenApi } from '@/server/api/openapi'
import { buildPoppyJson } from '@/server/poppy/discovery'

// OpenAPI 1st version (FR-INT-03; design §10.1).

const spec = buildOpenApi('https://quest.example')

function refs(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((n) => refs(n, out))
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === '$ref' && typeof v === 'string') out.push(v)
      else refs(v, out)
    }
  }
  return out
}

function resolve(ref: string): unknown {
  return ref
    .replace(/^#\//, '')
    .split('/')
    .reduce<unknown>((n, part) => (n as Record<string, unknown> | undefined)?.[part], spec)
}

describe('buildOpenApi', () => {
  it('is OpenAPI 3.1 served under /api/v1', () => {
    expect(spec.openapi).toBe('3.1.0')
    expect(spec.servers).toEqual([{ url: 'https://quest.example/api/v1' }])
  })

  it('documents the quest, participation and account endpoints', () => {
    expect(Object.keys(spec.paths).sort()).toEqual([
      '/device/code',
      '/device/revoke',
      '/device/token',
      '/leaderboard',
      '/me',
      '/me/participations',
      '/me/points',
      '/me/referrer',
      '/participations/{participationId}',
      '/quests',
      '/quests/{questId}',
      '/quests/{questId}/participations',
      '/wallet/balances',
    ])
  })

  it('documents joining as scope quests:execute with an empty body and the running/finished split', () => {
    const op = spec.paths['/quests/{questId}/participations'].post
    expect(op.security).toEqual([{ poppyOAuth: ['quests:execute'] }, { deviceToken: ['quests:execute'] }])
    expect(op.requestBody.content['application/json'].schema).toEqual({ type: 'object', additionalProperties: false, maxProperties: 0 })
    expect(Object.keys(op.responses)).toEqual(expect.arrayContaining(['200', '202', '409', '503']))
    expect(spec.components.schemas.Participation).toBeDefined()
  })

  it('has the poppyOAuth scheme with the same scope texts as poppy.json (spec §4.7)', () => {
    const flow = spec.components.securitySchemes.poppyOAuth.flows.authorizationCode
    expect(flow.authorizationUrl).toBe('https://quest.example/oauth/authorize')
    expect(flow.tokenUrl).toBe('https://quest.example/oauth/token')
    expect(flow.scopes).toEqual(buildPoppyJson('https://quest.example').auth.scopes)
  })

  it('names the scope each operation needs', () => {
    expect(spec.paths['/me'].get.security).toEqual([{ poppyOAuth: ['profile:read'] }, { deviceToken: ['profile:read'] }])
    expect(spec.paths['/me/points'].get.security).toEqual([{ poppyOAuth: ['profile:read'] }, { deviceToken: ['profile:read'] }])
    expect(spec.paths['/wallet/balances'].get.security).toEqual([{ poppyOAuth: ['wallet:read'] }, { deviceToken: ['wallet:read'] }])
    expect(spec.paths['/me/referrer'].put.security).toEqual([{ poppyOAuth: ['profile:write'] }])
    expect(spec.paths['/leaderboard'].get.security).toEqual([{}, { poppyOAuth: ['profile:read'] }, { deviceToken: ['profile:read'] }])
    expect(spec.components.schemas.SetReferrer).toMatchObject({ additionalProperties: false, required: ['code'] })
    // Quests work signed out too; a token adds my_status.
    expect(spec.paths['/quests'].get.security).toEqual([{}, { poppyOAuth: ['quests:read'] }, { deviceToken: ['quests:read'] }])
    const quest = spec.components.schemas.Quest as { properties: Record<string, unknown> }
    expect(quest.properties).toHaveProperty('my_status')
  })

  it('offers device sign-in after Poppy, and never for profile:write (design §18.7.2, §18.7.3)', () => {
    expect(spec.components.securitySchemes.deviceToken).toMatchObject({ type: 'http', scheme: 'bearer' })
    expect(spec.info.description.indexOf('poppyOAuth')).toBeLessThan(spec.info.description.indexOf('device sign-in'))
    const start = spec.paths['/device/code'].post
    expect(start.security).toEqual([])
    expect(JSON.stringify(start.requestBody)).toContain('urn:agent-quest:device')
    expect(JSON.stringify(start.requestBody)).not.toContain('profile:write')
  })

  it('resolves every $ref', () => {
    const all = refs(spec)
    expect(all.length).toBeGreaterThan(0)
    for (const r of all) expect(resolve(r), r).toBeDefined()
  })

  it('embeds component schemas without $schema or $id', () => {
    for (const s of Object.values(spec.components.schemas)) {
      expect(s).not.toHaveProperty('$schema')
      expect(s).not.toHaveProperty('$id')
    }
  })

  it('describes errors with every body error code', () => {
    const err = spec.components.schemas.Error as { properties: { error: { enum: string[] } } }
    expect(err.properties.error.enum).toEqual(expect.arrayContaining(['invalid_session', 'version_unsupported', 'rate_limited']))
    expect(err.properties.error.enum).not.toContain('token_required')
  })

  it('tells agents about the Poppy headers and Retry-After', () => {
    expect(spec.info.description).toMatch(/Poppy-Session/)
    expect(spec.paths['/quests'].get.responses['429'].headers['Retry-After']).toBeDefined()
  })
})
