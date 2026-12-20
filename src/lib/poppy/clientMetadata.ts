import type { JWK } from 'jose'

import { PoppyError } from './errors'

// Fetches JSON from an HTTPS URL without following redirects (spec §5.2 step 1).
export type FetchJson = (url: string) => Promise<unknown>

const MAX_BYTES = 64 * 1024
const TIMEOUT_MS = 5_000

function assertPublicHttpsUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new PoppyError('invalid_session', `not a URL: ${raw}`)
  }
  if (url.protocol !== 'https:') {
    throw new PoppyError('invalid_session', `not https: ${raw}`)
  }
  const host = url.hostname
  // Minimal SSRF guard for a toy service: no IP literals, no localhost.
  if (host === 'localhost' || host.endsWith('.localhost') || /^[\d.]+$/.test(host) || host.startsWith('[')) {
    throw new PoppyError('invalid_session', `host not allowed: ${host}`)
  }
  return url
}

export const defaultFetchJson: FetchJson = async (raw) => {
  const url = assertPublicHttpsUrl(raw)
  const res = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Accept: 'application/json' },
  })
  if (!res.ok) {
    throw new PoppyError('invalid_session', `fetch ${url.href} failed: ${res.status}`)
  }
  const text = await res.text()
  if (text.length > MAX_BYTES) {
    throw new PoppyError('invalid_session', `response too large: ${url.href}`)
  }
  return JSON.parse(text) as unknown
}

export interface AgentKeys {
  clientId: string
  keys: JWK[]
}

const CACHE_TTL_MS = 5 * 60 * 1000
const cache = new Map<string, { value: AgentKeys; expiresAt: number }>()

export function clearAgentKeyCache() {
  cache.clear()
}

async function loadAgentKeys(clientId: string, fetchJson: FetchJson): Promise<AgentKeys> {
  const clientUrl = assertPublicHttpsUrl(clientId)
  const metadata = (await fetchJson(clientId)) as Record<string, unknown> | null
  if (!metadata || metadata.client_id !== clientId) {
    throw new PoppyError('invalid_session', 'client metadata client_id mismatch')
  }
  const jwksUri = metadata.jwks_uri
  if (typeof jwksUri !== 'string') {
    throw new PoppyError('invalid_session', 'client metadata has no jwks_uri')
  }
  const jwksUrl = assertPublicHttpsUrl(jwksUri)
  if (jwksUrl.hostname !== clientUrl.hostname) {
    throw new PoppyError('invalid_session', 'jwks_uri is not on the client_id domain')
  }
  const jwks = (await fetchJson(jwksUri)) as { keys?: unknown } | null
  if (!jwks || !Array.isArray(jwks.keys)) {
    throw new PoppyError('invalid_session', 'jwks has no keys')
  }
  return { clientId, keys: jwks.keys as JWK[] }
}

// Returns the jwks key named by `kid`. Refetches once on a miss, to pick up key rotation.
export async function findAgentKey(clientId: string, kid: string, fetchJson: FetchJson): Promise<JWK> {
  const now = Date.now()
  const cached = cache.get(clientId)
  const fromCache = cached && cached.expiresAt > now ? cached.value : null

  let entry = fromCache ?? (await loadAgentKeys(clientId, fetchJson))
  let key = entry.keys.find((k) => k.kid === kid)
  if (!key && fromCache) {
    entry = await loadAgentKeys(clientId, fetchJson)
    key = entry.keys.find((k) => k.kid === kid)
  }
  cache.set(clientId, { value: entry, expiresAt: now + CACHE_TTL_MS })

  if (!key) {
    throw new PoppyError('invalid_session', `no jwks key with kid ${kid}`)
  }
  if ('d' in key) {
    throw new PoppyError('invalid_session', 'jwks contains a private key')
  }
  return key
}
