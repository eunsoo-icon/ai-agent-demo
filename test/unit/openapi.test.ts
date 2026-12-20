import { describe, expect, it } from 'vitest'

import { buildOpenApi } from '@/server/api/openapi'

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

  it('documents the signed-out endpoints', () => {
    expect(Object.keys(spec.paths).sort()).toEqual(['/quests', '/quests/{questId}'])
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
