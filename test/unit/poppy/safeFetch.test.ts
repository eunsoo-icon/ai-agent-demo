import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { ApiError } from '@/server/http/errors'
import {
  assertAgentUrl,
  cacheSeconds,
  isForbiddenAddress,
  MAX_RESPONSE_BYTES,
  readCapped,
  readClientDocument,
  safeFetchJson,
  safeLookup,
  withTestOverrides,
} from '@/server/poppy/safeFetch'

// Fetching agent-supplied URLs (spec §3 "MUST NOT connect to a loopback, private, or link-local
// address"; design §11.5).

describe('isForbiddenAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    'not-an-ip',
  ])('blocks %s', (addr) => {
    expect(isForbiddenAddress(addr)).toBe(true)
  })

  it.each(['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700::1111', '::ffff:8.8.8.8'])('allows %s', (addr) => {
    expect(isForbiddenAddress(addr)).toBe(false)
  })
})

describe('assertAgentUrl', () => {
  it('accepts a public https URL', () => {
    expect(assertAgentUrl('https://agent.example/client.json').host).toBe('agent.example')
  })

  it.each([
    ['http://agent.example/client.json', /https/],
    ['https://user:pw@agent.example/client.json', /credentials/],
    ['https://127.0.0.1/client.json', /not allowed/],
    ['https://[::1]/client.json', /not allowed/],
    ['https://10.0.0.5/x', /not allowed/],
    ['https://localhost/x', /not allowed/],
    ['https://api.localhost/x', /not allowed/],
    ['not a url', /not a URL/],
  ])('rejects %s', (url, msg) => {
    expect(() => assertAgentUrl(url)).toThrow(msg)
    try {
      assertAgentUrl(url)
    } catch (e) {
      expect((e as ApiError).code).toBe('invalid_session')
    }
  })
})

describe('safeLookup', () => {
  it('refuses a host name that resolves only to loopback addresses', async () => {
    const err = await new Promise<NodeJS.ErrnoException | null>((resolve) =>
      safeLookup('localhost', {}, (e) => resolve(e)),
    )
    expect(err?.code).toBe('EFORBIDDENADDR')
  })

  it('refuses it for multi-address lookups too', async () => {
    const err = await new Promise<NodeJS.ErrnoException | null>((resolve) =>
      safeLookup('localhost', { all: true }, (e) => resolve(e)),
    )
    expect(err?.code).toBe('EFORBIDDENADDR')
  })
})

describe('safeFetchJson', () => {
  it('rejects loopback before any connection', async () => {
    await expect(safeFetchJson('https://127.0.0.1/client.json')).rejects.toThrow(/not allowed/)
  })

  it('rejects plain http', async () => {
    await expect(safeFetchJson('http://agent.example/client.json')).rejects.toThrow(/https/)
  })
})

describe('readClientDocument', () => {
  it.each([301, 302, 307, 308])('refuses a %i redirect instead of following it', async (status) => {
    const res = new Response(null, { status, headers: { Location: 'https://127.0.0.1/client.json' } })
    await expect(readClientDocument(res)).rejects.toThrow(/redirects are not followed/)
  })

  it('refuses an error status', async () => {
    await expect(readClientDocument(new Response('{}', { status: 404 }))).rejects.toThrow(/HTTP 404/)
  })

  it('refuses a body that is not JSON', async () => {
    await expect(readClientDocument(new Response('<html>'))).rejects.toThrow(/not JSON/)
  })

  it('returns the JSON and its cache lifetime', async () => {
    const res = new Response('{"a":1}', { headers: { 'Cache-Control': 'max-age=600' } })
    expect(await readClientDocument(res)).toEqual({ json: { a: 1 }, maxAgeSec: 600 })
  })
})

describe('readCapped', () => {
  const stream = (bytes: number) => new Response(new Uint8Array(bytes).fill(32)).body

  it('reads up to 100 KB', async () => {
    expect((await readCapped(stream(MAX_RESPONSE_BYTES))).length).toBe(MAX_RESPONSE_BYTES)
  })

  it('stops at 100 KB + 1 byte', async () => {
    await expect(readCapped(stream(MAX_RESPONSE_BYTES + 1))).rejects.toThrow(/100 KB/)
  })
})

describe('cacheSeconds', () => {
  it.each([
    [null, 300],
    ['max-age=10', 60],
    ['public, max-age=600', 600],
    ['max-age=86400', 3600],
    ['no-store', 60],
    ['private, no-cache', 60],
  ])('%s -> %i s', (header, sec) => {
    expect(cacheSeconds(header)).toBe(sec)
  })
})

describe('withTestOverrides', () => {
  it('serves mapped URLs from fixture files and passes others through', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aq-fixture-'))
    const file = join(dir, 'agent.json')
    writeFileSync(file, JSON.stringify({ client_id: 'https://fake-agent.test/agent.json' }))
    const base = async () => ({ json: 'from-base', maxAgeSec: 300 })
    const f = withTestOverrides(base, JSON.stringify({ 'https://fake-agent.test/agent.json': file }))
    expect((await f('https://fake-agent.test/agent.json')).json).toEqual({ client_id: 'https://fake-agent.test/agent.json' })
    expect((await f('https://other.example/x')).json).toBe('from-base')
  })

  it('is a no-op without overrides', () => {
    const base = async () => ({ json: null, maxAgeSec: 60 })
    expect(withTestOverrides(base, undefined)).toBe(base)
  })
})
