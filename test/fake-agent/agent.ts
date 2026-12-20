// Fake Personal Agent (design §13.2). Implements the agent side of Personal Agent Protocol 1.0 for
// tests: published keys, delegations, Session JWTs, discovery checks and API calls.
// P2 covers the signed-out flow; P3 adds sign-in (PKCE, client assertion, tokens).

import {
  base64url,
  calculateJwkThumbprint,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type CryptoKey,
  type JWK,
} from 'jose'

export type KeyPair = { publicKey: CryptoKey; privateKey: CryptoKey }

export interface FakeAgentOptions {
  clientId?: string
  /** Root key algorithm for delegations (spec §5.2 allows ES256 and PS384). */
  rootAlg?: 'ES256' | 'PS384'
  rsaModulusLength?: number
  clientName?: string
}

export interface SessionOptions {
  method?: string
  /** Absolute URL the request goes to; `htu` is this without query and fragment. */
  url: string
  userId?: string
  sid?: string
  agentId?: string
  accessToken?: string
  iat?: number
  jti?: string
  aud?: string
  /** Extra or overriding claims. */
  claims?: Record<string, unknown>
  /** Extra or overriding protected header members. */
  header?: Record<string, unknown>
  /** Delegation to embed; default is a fresh one for `userId`. `null` sends none. */
  delegation?: string | null
  signWith?: KeyPair
}

export interface DelegationOptions {
  iat?: number
  exp?: number
  kid?: string
  iss?: string
  payload?: Record<string, unknown>
  signWith?: KeyPair
  alg?: 'ES256' | 'PS384'
  /** Delegated public key; default is the agent's delegated key. */
  cnfJwk?: JWK
}

const nowSec = () => Math.floor(Date.now() / 1000)

export class FakeAgent {
  readonly clientId: string
  readonly jwksUri: string
  readonly rootKid = 'root-1'
  readonly clientName: string
  rootAlg: 'ES256' | 'PS384'
  root!: KeyPair
  rootPublicJwk!: JWK
  delegated!: KeyPair
  delegatedPublicJwk!: JWK
  /** Clock for signing, in Unix seconds. Tests move it. */
  now: () => number = nowSec

  private constructor(opts: FakeAgentOptions) {
    this.clientId = opts.clientId ?? 'https://fake-agent.test/agent.json'
    this.jwksUri = new URL('/jwks.json', this.clientId).href
    this.rootAlg = opts.rootAlg ?? 'ES256'
    this.clientName = opts.clientName ?? 'Fake Agent'
  }

  static async create(opts: FakeAgentOptions = {}): Promise<FakeAgent> {
    const a = new FakeAgent(opts)
    a.root = (await generateKeyPair(a.rootAlg, {
      extractable: true,
      ...(a.rootAlg === 'PS384' ? { modulusLength: opts.rsaModulusLength ?? 2048 } : {}),
    })) as KeyPair
    a.rootPublicJwk = { ...(await exportJWK(a.root.publicKey)), kid: a.rootKid, alg: a.rootAlg, use: 'sig' }
    a.delegated = (await generateKeyPair('ES256', { extractable: true })) as KeyPair
    a.delegatedPublicJwk = await exportJWK(a.delegated.publicKey)
    return a
  }

  /** Client ID Metadata Document (spec §4.1). */
  metadata(): Record<string, unknown> {
    return {
      client_id: this.clientId,
      client_name: this.clientName,
      jwks_uri: this.jwksUri,
      redirect_uris: ['http://127.0.0.1/callback'],
      token_endpoint_auth_method: 'private_key_jwt',
    }
  }

  jwks(): { keys: JWK[] } {
    return { keys: [this.rootPublicJwk] }
  }

  /** In-memory client metadata hosting (design §13.2 level 1). */
  fetchJson = async (url: string) => {
    if (url === this.clientId) return { json: this.metadata(), maxAgeSec: 300 }
    if (url === this.jwksUri) return { json: this.jwks(), maxAgeSec: 300 }
    throw new Error(`fake agent does not host ${url}`)
  }

  async delegation(o: DelegationOptions = {}): Promise<string> {
    const iat = o.iat ?? this.now() - 60
    return new SignJWT({ cnf: { jwk: o.cnfJwk ?? this.delegatedPublicJwk }, ...o.payload })
      .setProtectedHeader({ alg: o.alg ?? this.rootAlg, typ: 'poppy-delegation+jwt', kid: o.kid ?? this.rootKid })
      .setIssuer(o.iss ?? this.clientId)
      .setIssuedAt(iat)
      .setExpirationTime(o.exp ?? iat + 6 * 3600)
      .setJti(crypto.randomUUID())
      .sign((o.signWith ?? this.root).privateKey)
  }

  async sessionJwt(o: SessionOptions, audience: string): Promise<string> {
    const dlg = o.delegation === undefined ? await this.delegation() : o.delegation
    const target = new URL(o.url)
    const header: Record<string, unknown> = {
      alg: 'ES256',
      typ: 'poppy-session+jwt',
      kid: await calculateJwkThumbprint(this.delegatedPublicJwk, 'sha256'),
      ...(dlg === null ? {} : { poppy_dlg: dlg }),
      ...o.header,
    }
    const claims: Record<string, unknown> = {
      sid: o.sid ?? 'sess-1',
      sub: o.userId ?? 'user-1',
      htm: (o.method ?? 'GET').toUpperCase(),
      htu: `${target.origin}${target.pathname}`,
      jti: o.jti ?? crypto.randomUUID(),
      ...(o.agentId ? { agent_id: o.agentId } : {}),
      ...(o.accessToken ? { ath: await sha256b64url(o.accessToken) } : {}),
      ...o.claims,
    }
    return new SignJWT(claims)
      .setProtectedHeader(header as never)
      .setIssuer(this.clientId)
      .setAudience(o.aud ?? audience)
      .setIssuedAt(o.iat ?? this.now())
      .sign((o.signWith ?? this.delegated).privateKey)
  }

  /** Builds a signed request the way a Personal Agent sends one. */
  async request(
    url: string,
    audience: string,
    o: Omit<SessionOptions, 'url'> & { version?: string | null; init?: RequestInit } = {},
  ): Promise<Request> {
    const headers = new Headers(o.init?.headers)
    headers.set('Poppy-Session', await this.sessionJwt({ ...o, url }, audience))
    if (o.version !== null) headers.set('Poppy-Version', o.version ?? '1.0')
    if (o.accessToken) headers.set('Authorization', `Bearer ${o.accessToken}`)
    return new Request(url, { ...o.init, method: o.method ?? 'GET', headers })
  }
}

async function sha256b64url(value: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return base64url.encode(new Uint8Array(d))
}

export interface Discovery {
  companyId: string
  openapiUrl: string
  document: Record<string, unknown>
}

/**
 * Agent-side discovery (spec §3, §3.1): fetch poppy.json, check the version and that
 * `organization.domain` is the host that served it, and find the OpenAPI document.
 */
export async function discover(fetchFn: (r: Request) => Promise<Response>, domainUrl: string): Promise<Discovery> {
  const url = new URL('/.well-known/poppy.json', domainUrl)
  const res = await fetchFn(new Request(url))
  if (!res.ok) throw new Error(`poppy.json: HTTP ${res.status}`)
  const doc = (await res.json()) as {
    protocol_version?: string
    organization?: { domain?: string }
    auth?: { issuer?: string }
    apis?: Array<{ type?: string; url?: string }>
  }
  if (doc.protocol_version?.split('.')[0] !== '1') throw new Error('poppy.json: unsupported protocol_version')
  const domain = doc.organization?.domain
  if (!domain || domain.toLowerCase() !== url.host.toLowerCase()) throw new Error('poppy.json: organization.domain is not the serving host')
  const openapi = doc.apis?.find((a) => a.type === 'openapi')?.url
  if (!openapi || new URL(openapi).protocol !== url.protocol) throw new Error('poppy.json: no usable openapi URL')
  // Without an OAuth issuer the company identifier is https://{domain} (spec §3.1).
  const companyId = (doc.auth?.issuer ?? `${url.protocol}//${domain}`).toLowerCase()
  return { companyId, openapiUrl: openapi, document: doc }
}
