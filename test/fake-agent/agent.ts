// Fake Personal Agent (design §13.2). Implements the agent side of Personal Agent Protocol 1.0 for
// tests: published keys, delegations, Session JWTs, discovery checks and API calls.
// P2: the signed-out flow. P3: Direct Sign-In (PKCE, client assertion, token, refresh, revoke).

import {
  base64url,
  calculateJwkThumbprint,
  exportJWK,
  generateKeyPair,
  importJWK,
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
  /** redirect_uris in the client metadata (spec §4.1). Default: a loopback URI and an HTTPS one. */
  redirectUris?: string[]
}

export interface AssertionOptions {
  iat?: number
  exp?: number
  jti?: string
  aud?: string
  iss?: string
  sub?: string
  kid?: string | null
  alg?: string
  signWith?: KeyPair
  claims?: Record<string, unknown>
}

export interface AuthorizeOptions {
  scopes: string[]
  state?: string
  challenge: string
  redirectUri?: string
  resource?: string | null
  prompt?: string
  referralCode?: string
  extra?: Record<string, string>
}

export interface TokenSet {
  access_token: string
  refresh_token: string
  token_type: string
  expires_in: number
  scope: string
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
  readonly redirectUris: string[]
  rootAlg: 'ES256' | 'PS384'
  root!: KeyPair
  rootPublicJwk!: JWK
  delegated!: KeyPair
  delegatedPublicJwk!: JWK
  /** Clock for signing, in Unix seconds. Tests move it. */
  now: () => number = nowSec

  private constructor(opts: FakeAgentOptions) {
    this.clientId = opts.clientId ?? 'https://fake-agent.test/agent.json'
    // Next to the metadata document, so a GitHub Pages project path (/aq-fake-agent/) works too.
    this.jwksUri = new URL('jwks.json', this.clientId).href
    this.rootAlg = opts.rootAlg ?? 'ES256'
    this.clientName = opts.clientName ?? 'Fake Agent'
    this.redirectUris = opts.redirectUris ?? ['http://127.0.0.1/callback', new URL('/callback', this.clientId).href]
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

  /** Private keys, so another process (the level 2 runner) can act as the same agent. */
  async exportKeys(): Promise<{ root: JWK; delegated: JWK }> {
    return { root: await exportJWK(this.root.privateKey), delegated: await exportJWK(this.delegated.privateKey) }
  }

  static async restore(opts: FakeAgentOptions, keys: { root: JWK; delegated: JWK }): Promise<FakeAgent> {
    const a = new FakeAgent(opts)
    const pub = (jwk: JWK): JWK => {
      const out: JWK = { ...jwk }
      for (const m of ['d', 'p', 'q', 'dp', 'dq', 'qi'] as const) delete out[m]
      return out
    }
    const pair = async (jwk: JWK, alg: string): Promise<KeyPair> => ({
      privateKey: (await importJWK(jwk, alg, { extractable: true })) as CryptoKey,
      publicKey: (await importJWK(pub(jwk), alg, { extractable: true })) as CryptoKey,
    })
    a.root = await pair(keys.root, a.rootAlg)
    a.rootPublicJwk = { ...pub(keys.root), kid: a.rootKid, alg: a.rootAlg, use: 'sig' }
    a.delegated = await pair(keys.delegated, 'ES256')
    a.delegatedPublicJwk = pub(keys.delegated)
    return a
  }

  /** Client ID Metadata Document (spec §4.1). */
  metadata(): Record<string, unknown> {
    return {
      client_id: this.clientId,
      client_name: this.clientName,
      jwks_uri: this.jwksUri,
      redirect_uris: this.redirectUris,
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

  // --- Direct Sign-In (spec §4.1-§4.5) ---

  /** PKCE S256 pair (RFC 7636). */
  static async pkce(): Promise<{ verifier: string; challenge: string }> {
    const verifier = base64url.encode(crypto.getRandomValues(new Uint8Array(32)))
    return { verifier, challenge: await sha256b64url(verifier) }
  }

  authorizeUrl(issuer: string, o: AuthorizeOptions): string {
    const url = new URL('/oauth/authorize', issuer)
    const p = url.searchParams
    p.set('response_type', 'code')
    p.set('client_id', this.clientId)
    p.set('redirect_uri', o.redirectUri ?? this.redirectUris[0])
    p.set('scope', o.scopes.join(' '))
    if (o.state !== undefined) p.set('state', o.state)
    p.set('code_challenge', o.challenge)
    p.set('code_challenge_method', 'S256')
    if (o.resource !== null) p.set('resource', o.resource ?? issuer)
    if (o.prompt) p.set('prompt', o.prompt)
    if (o.referralCode) p.set('referral_code', o.referralCode)
    for (const [k, v] of Object.entries(o.extra ?? {})) p.set(k, v)
    return url.href
  }

  /** private_key_jwt client assertion, signed with the agent's published key (spec §4.1). */
  async clientAssertion(issuer: string, o: AssertionOptions = {}): Promise<string> {
    const iat = o.iat ?? this.now()
    const header: Record<string, unknown> = { alg: o.alg ?? this.rootAlg }
    if (o.kid !== null) header.kid = o.kid ?? this.rootKid
    return new SignJWT({ jti: o.jti ?? crypto.randomUUID(), ...o.claims })
      .setProtectedHeader(header as never)
      .setIssuer(o.iss ?? this.clientId)
      .setSubject(o.sub ?? this.clientId)
      .setAudience(o.aud ?? issuer)
      .setIssuedAt(iat)
      .setExpirationTime(o.exp ?? iat + 300)
      .sign((o.signWith ?? this.root).privateKey)
  }

  /** A form POST with client authentication, as the token and revocation endpoints expect. */
  async formRequest(url: string, params: Record<string, string>, o: AssertionOptions & { assertion?: string | null } = {}) {
    const issuer = new URL(url).origin
    const body = new URLSearchParams(params)
    if (o.assertion !== null) {
      body.set('client_assertion_type', 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer')
      body.set('client_assertion', o.assertion ?? (await this.clientAssertion(issuer, o)))
    }
    return new Request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    })
  }

  exchangeCode(issuer: string, code: string, verifier: string, o: AssertionOptions & { redirectUri?: string } = {}) {
    return this.formRequest(
      `${issuer}/oauth/token`,
      {
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        redirect_uri: o.redirectUri ?? this.redirectUris[0],
        resource: issuer,
      },
      o,
    )
  }

  refresh(issuer: string, refreshToken: string, o: AssertionOptions & { scope?: string } = {}) {
    return this.formRequest(
      `${issuer}/oauth/token`,
      { grant_type: 'refresh_token', refresh_token: refreshToken, ...(o.scope ? { scope: o.scope } : {}) },
      o,
    )
  }

  revoke(issuer: string, token: string, hint?: 'access_token' | 'refresh_token') {
    return this.formRequest(`${issuer}/oauth/revoke`, { token, ...(hint ? { token_type_hint: hint } : {}) })
  }
}

/**
 * Reads the redirect back from the authorization server the way an agent must (spec §4.2): `iss`
 * equal to the issuer, `state` equal to what it sent, then either a code or an error.
 */
export function readCallback(
  location: string,
  expect: { issuer: string; state?: string },
): { code: string } | { error: string; description?: string } {
  const url = new URL(location)
  const p = url.searchParams
  if (p.get('iss') !== expect.issuer) throw new Error(`callback iss ${p.get('iss')} is not ${expect.issuer}`)
  if ((p.get('state') ?? undefined) !== expect.state) throw new Error('callback state does not match')
  const error = p.get('error')
  if (error) return { error, description: p.get('error_description') ?? undefined }
  const code = p.get('code')
  if (!code) throw new Error('callback has neither code nor error')
  return { code }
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

export interface AuthServer {
  issuer: string
  authorizationEndpoint: string
  tokenEndpoint: string
  revocationEndpoint: string
}

/**
 * Agent-side sign-in discovery (spec §3.2): protected resource metadata for https://{domain},
 * then the issuer's metadata, which must list that resource in `protected_resources`.
 */
export async function discoverAuthServer(fetchFn: (r: Request) => Promise<Response>, companyId: string): Promise<AuthServer> {
  const pr = (await (await fetchFn(new Request(`${companyId}/.well-known/oauth-protected-resource`))).json()) as {
    resource?: string
    authorization_servers?: string[]
  }
  if (pr.resource !== companyId) throw new Error('protected resource metadata: resource is not the company')
  const issuer = pr.authorization_servers?.[0]
  if (!issuer) throw new Error('protected resource metadata: no authorization server')
  const as = (await (await fetchFn(new Request(`${issuer}/.well-known/oauth-authorization-server`))).json()) as Record<string, unknown>
  if (as.issuer !== issuer) throw new Error('authorization server metadata: issuer mismatch')
  if (!Array.isArray(as.protected_resources) || !as.protected_resources.includes(companyId)) {
    throw new Error('authorization server metadata: company is not a protected resource')
  }
  if (as.authorization_response_iss_parameter_supported !== true) throw new Error('authorization server does not return iss')
  return {
    issuer,
    authorizationEndpoint: String(as.authorization_endpoint),
    tokenEndpoint: String(as.token_endpoint),
    revocationEndpoint: String(as.revocation_endpoint),
  }
}

