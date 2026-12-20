import 'server-only'

import { lookup as dnsLookup, type LookupAddress } from 'node:dns'
import { readFileSync } from 'node:fs'
import { BlockList, isIP } from 'node:net'

import { Agent, fetch as undiciFetch } from 'undici'

import { ApiError } from '@/server/http/errors'

// Fetches agent-supplied URLs (client metadata, jwks) without reaching internal networks
// (spec §3: "MUST NOT connect to a loopback, private, or link-local address"; design §11.5).
// The address is checked after DNS resolution, on the address the socket actually connects to.

export const MAX_RESPONSE_BYTES = 100 * 1024
const TIMEOUT_MS = 5_000
export const MIN_CACHE_SEC = 60
export const MAX_CACHE_SEC = 3_600
const DEFAULT_CACHE_SEC = 300

const blocked = new BlockList()
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4')
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['2001:db8::', 32],
  ['64:ff9b::', 96],
  ['100::', 64],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6')
}

/** True for addresses an agent-supplied URL must not reach. */
export function isForbiddenAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return blocked.check(address, 'ipv4')
  if (family === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)
    if (mapped) return blocked.check(mapped[1], 'ipv4')
    return blocked.check(address, 'ipv6')
  }
  return true
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void

export function safeLookup(hostname: string, options: { all?: boolean }, callback: LookupCallback) {
  dnsLookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
    if (err) return callback(err, '')
    const allowed = addresses.filter((a) => !isForbiddenAddress(a.address))
    if (allowed.length === 0) {
      const e = Object.assign(new Error(`${hostname} resolves only to forbidden addresses`), { code: 'EFORBIDDENADDR' })
      return callback(e, '')
    }
    if (options.all) return callback(null, allowed)
    callback(null, allowed[0].address, allowed[0].family)
  })
}

const agent = new Agent({ connect: { lookup: safeLookup as never, timeout: TIMEOUT_MS } })

export interface FetchedJson {
  json: unknown
  /** Cache lifetime from the response's Cache-Control, clamped to 1 minute .. 1 hour. */
  maxAgeSec: number
}

/** Fetches JSON from an agent-supplied HTTPS URL. Injected in tests (design §13.2 level 1). */
export type FetchJson = (url: string) => Promise<FetchedJson>

function invalid(message: string): never {
  throw new ApiError('invalid_session', message)
}

/** Validates an agent-supplied URL: https, no credentials, host not a forbidden IP literal. */
export function assertAgentUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    invalid('client URL is not a URL')
  }
  if (url.protocol !== 'https:') invalid('client URL must use https')
  if (url.username || url.password) invalid('client URL must not carry credentials')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (isIP(host) && isForbiddenAddress(host)) invalid('client URL host is not allowed')
  if (host === 'localhost' || host.endsWith('.localhost')) invalid('client URL host is not allowed')
  return url
}

export function cacheSeconds(cacheControl: string | null): number {
  if (!cacheControl) return DEFAULT_CACHE_SEC
  if (/(^|,)\s*(no-store|no-cache)\s*(,|$)/i.test(cacheControl)) return MIN_CACHE_SEC
  const m = /(?:^|,)\s*max-age\s*=\s*(\d+)/i.exec(cacheControl)
  const sec = m ? Number(m[1]) : DEFAULT_CACHE_SEC
  return Math.min(MAX_CACHE_SEC, Math.max(MIN_CACHE_SEC, sec))
}

export async function readCapped(body: ReadableStream<Uint8Array> | null): Promise<string> {
  if (!body) return ''
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel()
      invalid('client document is larger than 100 KB')
    }
    chunks.push(value)
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}

/** Production fetcher: no redirects, no cookies or credentials, 5 s timeout, 100 KB cap. */
export const safeFetchJson: FetchJson = async (raw) => {
  const url = assertAgentUrl(raw)
  let res
  try {
    res = await undiciFetch(url, {
      dispatcher: agent,
      redirect: 'manual',
      credentials: 'omit',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { Accept: 'application/json' },
    })
  } catch {
    // Network detail (resolved addresses, DNS errors) stays out of the agent-facing message.
    invalid('could not fetch client document')
  }
  return readClientDocument(res as unknown as Response)
}

/**
 * Turns a fetched response into a client document. A 3xx is refused, never followed: the target of
 * a redirect would skip assertAgentUrl (design §11.5).
 */
export async function readClientDocument(res: Response): Promise<FetchedJson> {
  if (res.status >= 300 && res.status < 400) invalid('client document redirects are not followed')
  if (!res.ok) invalid(`client document fetch failed with HTTP ${res.status}`)
  const text = await readCapped(res.body as ReadableStream<Uint8Array> | null)
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    invalid('client document is not JSON')
  }
  return { json, maxAgeSec: cacheSeconds(res.headers.get('cache-control')) }
}

/**
 * Test-mode override (design §13.2 level 2): POPPY_TEST_CLIENT_OVERRIDES is a JSON object mapping
 * client URLs to local fixture files. env.ts refuses this variable in production.
 */
export function withTestOverrides(base: FetchJson, overridesJson: string | undefined): FetchJson {
  if (!overridesJson) return base
  const map = JSON.parse(overridesJson) as Record<string, string>
  return async (url) => {
    const file = map[url]
    if (!file) return base(url)
    return { json: JSON.parse(readFileSync(file, 'utf8')), maxAgeSec: MIN_CACHE_SEC }
  }
}
