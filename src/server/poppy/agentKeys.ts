import 'server-only'

import type { JWK } from 'jose'

import { ApiError } from '@/server/http/errors'

import { assertAgentUrl, type FetchJson } from './safeFetch'

// Resolves an agent's published keys from its client metadata (spec §4.1, §5.3 check 1).

/** At most one jwks refetch per jwks_uri in this window when a kid is unknown (guide: Rotating keys). */
export const UNKNOWN_KID_REFETCH_SEC = 30

export interface ClientDocument {
  clientId: string
  clientName?: string
  logoUri?: string
  jwksUri: string
  /** Raw `redirect_uris` entries; the authorization server validates them (spec §4.1). */
  redirectUris: string[]
  keys: JWK[]
}

interface Entry {
  doc: ClientDocument
  expiresAt: number
}

function invalid(message: string): never {
  throw new ApiError('invalid_session', message)
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined
}

export class AgentKeyResolver {
  private docs = new Map<string, Entry>()
  private jwksRefetchedAt = new Map<string, number>()

  constructor(
    private readonly fetchJson: FetchJson,
    private readonly nowSec: () => number = () => Math.floor(Date.now() / 1000),
  ) {}

  private async load(clientId: string): Promise<Entry> {
    const clientUrl = assertAgentUrl(clientId)
    const meta = await this.fetchJson(clientId)
    const m = meta.json as Record<string, unknown> | null
    if (!m || typeof m !== 'object') invalid('client metadata is not an object')
    if (m.client_id !== clientId) invalid('client metadata client_id does not match its URL')
    const jwksUri = asString(m.jwks_uri)
    if (!jwksUri) invalid('client metadata has no jwks_uri')
    const jwksUrl = assertAgentUrl(jwksUri)
    if (jwksUrl.host.toLowerCase() !== clientUrl.host.toLowerCase()) invalid('jwks_uri is not on the client_id domain')
    const jwks = await this.fetchJwks(jwksUri)
    const doc: ClientDocument = {
      clientId,
      clientName: asString(m.client_name),
      logoUri: asString(m.logo_uri),
      jwksUri,
      redirectUris: Array.isArray(m.redirect_uris) ? m.redirect_uris.filter((u): u is string => typeof u === 'string') : [],
      keys: jwks.keys,
    }
    return { doc, expiresAt: this.nowSec() + Math.min(meta.maxAgeSec, jwks.maxAgeSec) }
  }

  private async fetchJwks(jwksUri: string): Promise<{ keys: JWK[]; maxAgeSec: number }> {
    const res = await this.fetchJson(jwksUri)
    const j = res.json as { keys?: unknown } | null
    if (!j || !Array.isArray(j.keys)) invalid('jwks has no keys array')
    return { keys: j.keys as JWK[], maxAgeSec: res.maxAgeSec }
  }

  /** Client metadata and keys, from cache while fresh. */
  async document(clientId: string): Promise<ClientDocument> {
    const cached = this.docs.get(clientId)
    if (cached && cached.expiresAt > this.nowSec()) return cached.doc
    const entry = await this.load(clientId)
    this.docs.set(clientId, entry)
    return entry.doc
  }

  /** The public key named by `kid`. An unknown kid triggers at most one rate-limited jwks refetch. */
  async key(clientId: string, kid: string): Promise<JWK> {
    let doc = await this.document(clientId)
    let key = doc.keys.find((k) => k.kid === kid)
    if (!key) {
      const now = this.nowSec()
      const last = this.jwksRefetchedAt.get(doc.jwksUri) ?? -Infinity
      if (now - last >= UNKNOWN_KID_REFETCH_SEC) {
        this.jwksRefetchedAt.set(doc.jwksUri, now)
        const jwks = await this.fetchJwks(doc.jwksUri)
        doc = { ...doc, keys: jwks.keys }
        this.docs.set(clientId, { doc, expiresAt: now + jwks.maxAgeSec })
        key = doc.keys.find((k) => k.kid === kid)
      }
    }
    if (!key) invalid('no published key matches the delegation kid')
    if (['d', 'p', 'q', 'dp', 'dq', 'qi', 'k'].some((m) => m in key)) invalid('jwks contains private key material')
    return key
  }

  clear() {
    this.docs.clear()
    this.jwksRefetchedAt.clear()
  }
}
