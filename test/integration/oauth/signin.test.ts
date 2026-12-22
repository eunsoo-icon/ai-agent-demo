import { and, eq } from 'drizzle-orm'
import { exportJWK, importJWK } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { QuestDefinition } from '../../../config/quests'

import { agentIdentities, auditEvents, oauthGrants, poppyClients } from '@/server/db/schema'
import { approveConsent, ConsentRequestGone, declineConsent, getConsentRequest } from '@/server/oauth/consent'
import { disconnectAgent, listConnectedAgents } from '@/server/oauth/grants'

import { discover, discoverAuthServer, FakeAgent, readCallback, type TokenSet } from '../../fake-agent/agent'
import { createTestApp, hostAgents, ORIGIN, type TestApp } from '../../helpers/app'

// Direct Sign-In end to end at level 1 (design §13.2): the fake agent and the same handler functions
// the Next routes call. P3 completion condition: sign-in, token use, refusal after revocation, and
// T-05-b (assertion replay), T-05-c (code replay), T-05-d (refresh replay).

const NOW = Math.floor(new Date('2027-02-01T00:00:00Z').getTime() / 1000)
const IP = '203.0.113.1'

const SIGNUP: QuestDefinition = {
  id: 'signup',
  kind: 'signup',
  status: 'active',
  startsAt: '2027-01-01T00:00:00Z',
  endsAt: null,
  rewardPoints: 100,
  rewardCapPoints: 100_000,
  template: null,
  gasBudgetWei: '0',
  title: { ko: '가입', en: 'Sign up' },
  description: { ko: '가입', en: 'Sign up.' },
}
const BADGE: QuestDefinition = {
  ...SIGNUP,
  id: 'mint-badge',
  kind: 'onchain',
  rewardPoints: 10,
  template: 'badge-mint-v1',
  gasBudgetWei: '1000000000000000',
  title: { ko: '배지', en: 'Badge' },
}

let agent: FakeAgent
/** A second agent hosted alongside, for cross-client checks. */
let other: FakeAgent
let app: TestApp
let now: number

beforeEach(async () => {
  now = NOW
  agent = await FakeAgent.create()
  other = await FakeAgent.create({ clientId: 'https://other-agent.test/agent.json' })
  agent.now = () => now
  other.now = () => now
  app = await createTestApp(hostAgents(agent, other), { now: NOW, quests: [SIGNUP, BADGE] })
})

afterEach(async () => {
  await app.close()
})

function tick(sec: number) {
  now += sec
  app.setNow(now)
}

async function startSignIn(scopes: string[], o: { redirectUri?: string; state?: string } = {}) {
  const { verifier, challenge } = await FakeAgent.pkce()
  const state = o.state ?? `st-${crypto.randomUUID()}`
  const res = await app.fetch(new Request(agent.authorizeUrl(ORIGIN, { scopes, state, challenge, redirectUri: o.redirectUri })))
  expect(res.status).toBe(303)
  const consent = new URL(res.headers.get('location')!)
  expect(consent.origin + consent.pathname).toBe(`${ORIGIN}/ko/oauth/consent`)
  return { requestId: consent.searchParams.get('request')!, verifier, state }
}

async function signIn(name = 'alice', scopes = ['quests:read', 'profile:read'], approved = scopes) {
  const started = await startSignIn(scopes)
  const session = await app.webSignIn(name)
  const location = await approveConsent(app.deps, {
    requestId: started.requestId,
    session,
    approvedScopes: approved,
    ip: IP,
    delegationAgreed: true,
  })
  const cb = readCallback(location, { issuer: ORIGIN, state: started.state })
  if (!('code' in cb)) throw new Error(`sign-in failed: ${cb.error}`)
  const res = await app.fetch(await agent.exchangeCode(ORIGIN, cb.code, started.verifier))
  expect(res.status).toBe(200)
  return { tokens: (await res.json()) as TokenSet, code: cb.code, verifier: started.verifier, session }
}

const me = async (accessToken: string, o: { sid?: string; userId?: string } = {}) =>
  app.fetch(await agent.request(`${ORIGIN}/api/v1/me`, ORIGIN, { accessToken, sid: o.sid ?? 'sess-1', userId: o.userId ?? 'user-1' }))

async function grantOf(accountId: string) {
  const [g] = await app.deps.db.select().from(oauthGrants).where(eq(oauthGrants.accountId, accountId))
  return g
}

describe('sign-in, token use, revocation (P3 completion condition)', () => {
  it('discovers the issuer, signs in, calls the API, refreshes, and is refused after revocation', async () => {
    const d = await discover(app.fetch, ORIGIN)
    const as = await discoverAuthServer(app.fetch, d.companyId)
    expect(as).toEqual({
      issuer: ORIGIN,
      authorizationEndpoint: `${ORIGIN}/oauth/authorize`,
      tokenEndpoint: `${ORIGIN}/oauth/token`,
      revocationEndpoint: `${ORIGIN}/oauth/revoke`,
    })

    const { tokens } = await signIn('alice', ['quests:read', 'profile:read'])
    expect(tokens).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'quests:read profile:read' })
    expect(tokens.access_token).toMatch(/^aq_at_/)
    expect(tokens.refresh_token).toMatch(/^aq_rt_/)

    const res = await me(tokens.access_token)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = (await res.json()) as { wallet_address: string; points_balance: number; referral: { code: string; prompt: string } }
    expect(body.wallet_address).toMatch(/^0x[0-9a-fA-F]{40}$/)
    expect(body.points_balance).toBe(100) // the signup quest reward
    expect(body.referral.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/)

    // quests:read adds the caller's own status to the listing.
    const list = await app.fetch(await agent.request(`${ORIGIN}/api/v1/quests`, ORIGIN, { accessToken: tokens.access_token }))
    const quests = ((await list.json()) as { quests: Array<{ id: string; my_status?: string }> }).quests
    expect(quests.find((q) => q.id === 'mint-badge')?.my_status).toBe('not_joined')

    const r1 = await app.fetch(await agent.refresh(ORIGIN, tokens.refresh_token))
    expect(r1.status).toBe(200)
    const next = (await r1.json()) as TokenSet
    expect(next.refresh_token).not.toBe(tokens.refresh_token)
    expect((await me(next.access_token)).status).toBe(200)

    const rv = await app.fetch(await agent.revoke(ORIGIN, next.refresh_token, 'refresh_token'))
    expect(rv.status).toBe(200)
    for (const t of [tokens.access_token, next.access_token]) {
      const after = await me(t)
      expect(after.status).toBe(401)
      expect(after.headers.get('www-authenticate')).toContain('error="invalid_token"')
    }
    const again = await app.fetch(await agent.refresh(ORIGIN, next.refresh_token))
    expect(again.status).toBe(400)
    expect(await again.json()).toMatchObject({ error: 'invalid_grant' })
  })

  it('works with a PS384 agent key', async () => {
    const rsa = await FakeAgent.create({ rootAlg: 'PS384', clientId: 'https://rsa-agent.test/agent.json' })
    rsa.now = () => now
    agent = rsa
    await app.close()
    app = await createTestApp(rsa.fetchJson, { now: NOW, quests: [SIGNUP] })
    const { tokens } = await signIn('rsa-user')
    expect((await me(tokens.access_token)).status).toBe(200)
  })

  it('answers a missing token with 401 naming the scope and the resource metadata (spec §7)', async () => {
    const res = await app.fetch(await agent.request(`${ORIGIN}/api/v1/me`, ORIGIN))
    expect(res.status).toBe(401)
    const challenge = res.headers.get('www-authenticate')!
    expect(challenge).toContain('Bearer')
    expect(challenge).toContain('scope="profile:read"')
    expect(challenge).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"`)
  })

  it('answers a token without the scope with 403 insufficient_scope', async () => {
    const { tokens } = await signIn('narrow', ['quests:read'])
    const res = await me(tokens.access_token)
    expect(res.status).toBe(403)
    expect(res.headers.get('www-authenticate')).toContain('error="insufficient_scope"')
    expect(res.headers.get('www-authenticate')).toContain('scope="profile:read"')
  })

  it('records who the agent says the User is, per account (agent_identities)', async () => {
    const { tokens, session } = await signIn('ids')
    await me(tokens.access_token, { userId: 'poppy-user-7', sid: 'sess-ids' })
    const rows = await app.deps.db.select().from(agentIdentities)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ clientId: agent.clientId, poppyUserId: 'poppy-user-7' })
    const account = (await app.deps.db.select().from(oauthGrants))[0].accountId
    expect(rows[0].accountId).toBe(account)
    expect(session.privyUserId).toBe('did:privy:fake-ids')
  })

  it('ends a Session that switches accounts (spec §5.4: session_ended)', async () => {
    const a = await signIn('first')
    const b = await signIn('second')
    expect((await me(a.tokens.access_token, { sid: 'shared' })).status).toBe(200)
    const res = await me(b.tokens.access_token, { sid: 'shared' })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: 'session_ended' })
    // A new Session for the second account is fine.
    expect((await me(b.tokens.access_token, { sid: 'fresh' })).status).toBe(200)
  })
})

describe('client authentication (spec §4.1)', () => {
  async function tokenWith(o: Parameters<FakeAgent['clientAssertion']>[1] & { assertion?: string | null }) {
    const s = await startSignIn(['quests:read'])
    const session = await app.webSignIn('auth')
    const cb = readCallback(
      await approveConsent(app.deps, { requestId: s.requestId, session, approvedScopes: ['quests:read'], ip: IP, delegationAgreed: true }),
      { issuer: ORIGIN, state: s.state },
    ) as { code: string }
    return app.fetch(await agent.exchangeCode(ORIGIN, cb.code, s.verifier, o))
  }

  async function expectInvalidClient(res: Response) {
    expect(res.status).toBe(401)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toMatchObject({ error: 'invalid_client' })
  }

  it('T-05-b: refuses an assertion whose jti was already used', async () => {
    const assertion = await agent.clientAssertion(ORIGIN)
    expect((await tokenWith({ assertion })).status).toBe(200)
    await expectInvalidClient(await tokenWith({ assertion }))
  })

  it('requires aud to be exactly the issuer, not the token endpoint URL', async () => {
    await expectInvalidClient(await tokenWith({ aud: `${ORIGIN}/oauth/token` }))
    await expectInvalidClient(await tokenWith({ aud: `${ORIGIN}/` }))
  })

  it('accepts a lifetime of 300 seconds and refuses 301', async () => {
    expect((await tokenWith({ iat: now, exp: now + 300 })).status).toBe(200)
    await expectInvalidClient(await tokenWith({ iat: now, exp: now + 301 }))
  })

  it('refuses an assertion issued in the future, expired, or signed by another key', async () => {
    await expectInvalidClient(await tokenWith({ iat: now + 120, exp: now + 300 }))
    await expectInvalidClient(await tokenWith({ iat: now - 400, exp: now - 100 }))
    const stranger = await FakeAgent.create()
    await expectInvalidClient(await tokenWith({ signWith: stranger.root }))
  })

  it('refuses iss or sub other than the client_id', async () => {
    await expectInvalidClient(await tokenWith({ sub: 'https://other.test/agent.json' }))
    await expectInvalidClient(await tokenWith({ iss: 'https://other.test/agent.json' }))
  })

  it('refuses RS256 even with an RSA key that does not name its alg (only ES256 and PS384)', async () => {
    const rsa = await FakeAgent.create({ rootAlg: 'PS384', clientId: 'https://rsa-agent.test/agent.json' })
    rsa.now = () => now
    delete rsa.rootPublicJwk.alg
    await app.close()
    app = await createTestApp(rsa.fetchJson, { now: NOW })
    agent = rsa
    const rs256 = (await importJWK(await exportJWK(rsa.root.privateKey), 'RS256')) as CryptoKey
    const signWith = { privateKey: rs256, publicKey: rsa.root.publicKey }
    // The same key signing PS384 is accepted, so only the algorithm is refused.
    expect((await tokenWith({})).status).toBe(200)
    await expectInvalidClient(await tokenWith({ alg: 'RS256', signWith }))
  })

  it('refuses alg none and a missing assertion', async () => {
    const [h, p] = (await agent.clientAssertion(ORIGIN)).split('.')
    const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')
    await expectInvalidClient(await tokenWith({ assertion: `${header}.${p}.` }))
    expect(h).toBeTruthy()
    await expectInvalidClient(await tokenWith({ assertion: null }))
  })

  it('refuses a blocked agent with invalid_client', async () => {
    const s = await startSignIn(['quests:read'])
    const session = await app.webSignIn('blocked')
    const cb = readCallback(
      await approveConsent(app.deps, { requestId: s.requestId, session, approvedScopes: ['quests:read'], ip: IP, delegationAgreed: true }),
      { issuer: ORIGIN, state: s.state },
    ) as { code: string }
    await app.deps.db.update(poppyClients).set({ blocked: true }).where(eq(poppyClients.clientId, agent.clientId))
    await expectInvalidClient(await app.fetch(await agent.exchangeCode(ORIGIN, cb.code, s.verifier)))
  })
})

describe('authorization code (RFC 6749 §4.1.3, RFC 7636)', () => {
  async function approved(scopes = ['quests:read']) {
    const s = await startSignIn(scopes)
    const session = await app.webSignIn('coder')
    const cb = readCallback(
      await approveConsent(app.deps, { requestId: s.requestId, session, approvedScopes: scopes, ip: IP, delegationAgreed: true }),
      { issuer: ORIGIN, state: s.state },
    ) as { code: string }
    return { ...s, code: cb.code }
  }

  it('T-05-c: a reused code is refused and revokes what it issued', async () => {
    const a = await approved()
    const first = await app.fetch(await agent.exchangeCode(ORIGIN, a.code, a.verifier))
    const tokens = (await first.json()) as TokenSet
    const second = await app.fetch(await agent.exchangeCode(ORIGIN, a.code, a.verifier))
    expect(second.status).toBe(400)
    expect(await second.json()).toMatchObject({ error: 'invalid_grant' })

    const [grant] = await app.deps.db.select().from(oauthGrants)
    expect(grant.revokedReason).toBe('code_reuse')
    const list = await app.fetch(await agent.request(`${ORIGIN}/api/v1/quests`, ORIGIN, { accessToken: tokens.access_token }))
    expect(list.status).toBe(401)
    const r = await app.fetch(await agent.refresh(ORIGIN, tokens.refresh_token))
    expect(await r.json()).toMatchObject({ error: 'invalid_grant' })
    const audit = await app.deps.db.select().from(auditEvents).where(eq(auditEvents.eventType, 'agent.token_revoked'))
    expect(audit.map((e) => e.metadata)).toEqual([{ grantId: grant.id, reason: 'code_reuse' }])
  })

  it('refuses a wrong code_verifier, another redirect_uri, an expired code, and another resource', async () => {
    const a = await approved()
    const wrong = (await FakeAgent.pkce()).verifier
    expect(await (await app.fetch(await agent.exchangeCode(ORIGIN, a.code, wrong))).json()).toMatchObject({ error: 'invalid_grant' })
    const other = await app.fetch(await agent.exchangeCode(ORIGIN, a.code, a.verifier, { redirectUri: agent.redirectUris[1] }))
    expect(await other.json()).toMatchObject({ error: 'invalid_grant' })

    const c = await approved()
    const req = await agent.formRequest(`${ORIGIN}/oauth/token`, {
      grant_type: 'authorization_code',
      code: c.code,
      code_verifier: c.verifier,
      redirect_uri: agent.redirectUris[0],
      resource: 'https://other.example',
    })
    expect(await (await app.fetch(req)).json()).toMatchObject({ error: 'invalid_target' })
  })

  it('a code lasts 10 minutes, long enough for an agent that asks its user to log in first', async () => {
    // Muse (2026-12-22) asked for its own login between our redirect and the exchange: 65 s.
    const muse = await approved()
    tick(65)
    expect((await app.fetch(await agent.exchangeCode(ORIGIN, muse.code, muse.verifier))).status).toBe(200)

    const last = await approved()
    tick(599)
    expect((await app.fetch(await agent.exchangeCode(ORIGIN, last.code, last.verifier))).status).toBe(200)

    const late = await approved()
    tick(600)
    const res = await app.fetch(await agent.exchangeCode(ORIGIN, late.code, late.verifier))
    expect(await res.json()).toEqual({ error: 'invalid_grant', error_description: 'authorization code expired' })
  })

  it('refuses a code issued to another agent', async () => {
    const a = await approved()
    const res = await app.fetch(await other.exchangeCode(ORIGIN, a.code, a.verifier, { redirectUri: agent.redirectUris[0] }))
    expect(await res.json()).toMatchObject({ error: 'invalid_grant' })
  })

  it('refuses credentials in the URL and other content types', async () => {
    const res = await app.fetch(new Request(`${ORIGIN}/oauth/token?code=abc`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: '' }))
    expect(await res.json()).toMatchObject({ error: 'invalid_request' })
    const json = await app.fetch(new Request(`${ORIGIN}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }))
    expect(await json.json()).toMatchObject({ error: 'invalid_request' })
  })

  describe('token request log (diagnosing an agent that stops after consent)', () => {
    let lines: string[]
    beforeEach(() => {
      lines = []
      vi.spyOn(console, 'info').mockImplementation((line: unknown) => void lines.push(String(line)))
    })
    afterEach(() => vi.restoreAllMocks())

    const fieldsOf = (prefix: string) => {
      const line = lines.find((l) => l.startsWith(prefix))
      expect(line, `no log line starting with ${prefix}`).toBeDefined()
      return JSON.parse(line!.slice(line!.indexOf('{'))) as Record<string, unknown>
    }

    it('logs the request shape and every refusal, without code, verifier or assertion', async () => {
      const c = await approved()
      const req = await agent.formRequest(`${ORIGIN}/oauth/token`, {
        grant_type: 'authorization_code',
        code: c.code,
        code_verifier: c.verifier,
        redirect_uri: agent.redirectUris[0],
        resource: `${ORIGIN}/`,
      })
      const assertion = new URLSearchParams(await req.clone().text()).get('client_assertion')!
      req.headers.set('DPoP', 'eyJhbGciOiJFUzI1NiJ9.eyJodG0iOiJQT1NUIn0.c2ln')
      expect(await (await app.fetch(req)).json()).toMatchObject({ error: 'invalid_target' })

      expect(fieldsOf('[oauth] token request')).toEqual({
        contentType: 'application/x-www-form-urlencoded',
        dpopProof: true,
        authScheme: null,
        params: ['client_assertion', 'client_assertion_type', 'code', 'code_verifier', 'grant_type', 'redirect_uri', 'resource'],
        grantType: 'authorization_code',
        resource: [`${ORIGIN}/`],
        redirectUri: agent.redirectUris[0],
        clientIdParam: null,
        clientAssertionType: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
        scope: null,
        client: agent.clientId,
      })
      expect(fieldsOf('[oauth] request refused')).toMatchObject({ error: 'invalid_target' })
      const all = lines.join('\n')
      for (const secret of [c.code, c.verifier, assertion]) expect(all).not.toContain(secret)
    })

    it('logs a request refused before the form is read, with its content type', async () => {
      await app.fetch(new Request(`${ORIGIN}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }))
      expect(fieldsOf('[oauth] token request')).toEqual({ contentType: 'application/json', dpopProof: false, authScheme: null })
      expect(fieldsOf('[oauth] request refused')).toMatchObject({ error: 'invalid_request' })
    })

    it('logs a successful exchange too', async () => {
      const c = await approved()
      expect((await app.fetch(await agent.exchangeCode(ORIGIN, c.code, c.verifier))).status).toBe(200)
      expect(fieldsOf('[oauth] token request')).toMatchObject({ grantType: 'authorization_code', client: agent.clientId, resource: [ORIGIN] })
      expect(lines.some((l) => l.startsWith('[oauth] request refused'))).toBe(false)
    })
  })
})

describe('refresh tokens (spec §4.4)', () => {
  it('T-05-d: a rotated refresh token coming back revokes the whole sign-in', async () => {
    const { tokens } = await signIn('rotator')
    const r1 = (await (await app.fetch(await agent.refresh(ORIGIN, tokens.refresh_token))).json()) as TokenSet
    const replay = await app.fetch(await agent.refresh(ORIGIN, tokens.refresh_token))
    expect(replay.status).toBe(400)
    expect(await replay.json()).toMatchObject({ error: 'invalid_grant' })
    // The legitimate holder of the newer token is cut off too.
    expect(await (await app.fetch(await agent.refresh(ORIGIN, r1.refresh_token))).json()).toMatchObject({ error: 'invalid_grant' })
    expect((await me(r1.access_token)).status).toBe(401)
    const [grant] = await app.deps.db.select().from(oauthGrants)
    expect(grant.revokedReason).toBe('refresh_reuse')
  })

  it('narrows scope on request and never widens it', async () => {
    const { tokens } = await signIn('scoper', ['quests:read', 'profile:read'])
    const narrow = await app.fetch(await agent.refresh(ORIGIN, tokens.refresh_token, { scope: 'quests:read' }))
    const n = (await narrow.json()) as TokenSet
    expect(n.scope).toBe('quests:read')
    expect((await me(n.access_token)).status).toBe(403)
    const wide = await app.fetch(await agent.refresh(ORIGIN, n.refresh_token, { scope: 'quests:read quests:execute' }))
    expect(await wide.json()).toMatchObject({ error: 'invalid_scope' })
  })

  it('stops after 30 idle days', async () => {
    const { tokens } = await signIn('idle')
    tick(30 * 86400 + 1)
    expect(await (await app.fetch(await agent.refresh(ORIGIN, tokens.refresh_token))).json()).toMatchObject({ error: 'invalid_grant' })
  })
})

describe('revocation (RFC 7009, spec §4.6)', () => {
  it('deletes an access token alone and keeps the sign-in', async () => {
    const { tokens } = await signIn('rev-access')
    expect((await app.fetch(await agent.revoke(ORIGIN, tokens.access_token, 'access_token'))).status).toBe(200)
    expect((await me(tokens.access_token)).status).toBe(401)
    expect((await app.fetch(await agent.refresh(ORIGIN, tokens.refresh_token))).status).toBe(200)
  })

  it('answers 200 for unknown tokens and does not revoke another agent’s token', async () => {
    const { tokens } = await signIn('rev-other')
    expect((await app.fetch(await agent.revoke(ORIGIN, 'aq_rt_unknown'))).status).toBe(200)
    expect((await app.fetch(await other.revoke(ORIGIN, tokens.refresh_token))).status).toBe(200)
    expect((await me(tokens.access_token)).status).toBe(200)
  })
})

describe('authorize request checks (spec §4.2)', () => {
  const authorize = (o: Partial<Parameters<FakeAgent['authorizeUrl']>[1]> & { challenge?: string }) =>
    app.fetch(new Request(agent.authorizeUrl(ORIGIN, { scopes: ['quests:read'], state: 's1', challenge: 'a'.repeat(43), ...o })))

  it('shows an error page, never a redirect, for an unregistered redirect_uri', async () => {
    for (const redirectUri of ['https://evil.example/cb', 'https://fake-agent.test/other', 'http://localhost/callback']) {
      const res = await authorize({ redirectUri })
      expect(res.status).toBe(400)
      expect(res.headers.get('location')).toBeNull()
      expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    }
  })

  it('accepts any port on a registered loopback redirect URI (RFC 8252 §7.3)', async () => {
    const res = await authorize({ redirectUri: 'http://127.0.0.1:53121/callback' })
    expect(res.status).toBe(303)
    expect((await authorize({ redirectUri: 'http://127.0.0.1:53121/other' })).status).toBe(400)
  })

  it('redirects errors back with iss and state', async () => {
    const cases: Array<[Parameters<typeof authorize>[0], string]> = [
      [{ scopes: [] }, 'invalid_scope'],
      [{ scopes: ['quests:read', 'admin'] }, 'invalid_scope'],
      [{ resource: 'https://other.example' }, 'invalid_target'],
      [{ extra: { response_type: 'token' } }, 'unsupported_response_type'],
      [{ extra: { code_challenge_method: 'plain' } }, 'invalid_request'],
      [{ challenge: 'short' }, 'invalid_request'],
      [{ extra: { request_uri: 'urn:x' } }, 'invalid_request'],
    ]
    for (const [o, error] of cases) {
      const res = await authorize(o)
      expect(res.status).toBe(302)
      const cb = readCallback(res.headers.get('location')!, { issuer: ORIGIN, state: 's1' })
      expect(cb).toMatchObject({ error })
    }
  })

  it('refuses a blocked agent with an error page', async () => {
    await authorize({})
    await app.deps.db.update(poppyClients).set({ blocked: true }).where(eq(poppyClients.clientId, agent.clientId))
    expect((await authorize({})).status).toBe(403)
  })

  it('sends the User to the consent page in their language', async () => {
    const req = new Request(agent.authorizeUrl(ORIGIN, { scopes: ['quests:read'], challenge: 'a'.repeat(43) }), { headers: { cookie: 'aq_lang=en' } })
    const res = await app.fetch(req)
    expect(new URL(res.headers.get('location')!).pathname).toBe('/en/oauth/consent')
  })
})

describe('consent (spec §4.7, §10.8)', () => {
  it('grants only what the User ticked, and never more than requested', async () => {
    const { tokens } = await signIn('picker', ['quests:read', 'profile:read'], ['profile:read', 'quests:execute'])
    expect(tokens.scope).toBe('profile:read')
  })

  it('treats approving nothing as a decline', async () => {
    const s = await startSignIn(['quests:read'])
    const session = await app.webSignIn('none')
    const location = await approveConsent(app.deps, { requestId: s.requestId, session, approvedScopes: [], ip: IP, delegationAgreed: true })
    expect(readCallback(location, { issuer: ORIGIN, state: s.state })).toMatchObject({ error: 'access_denied' })
  })

  it('declines with access_denied, iss and state, and the request cannot be answered again', async () => {
    const s = await startSignIn(['quests:read'])
    const location = await declineConsent(app.deps, s.requestId)
    expect(readCallback(location, { issuer: ORIGIN, state: s.state })).toMatchObject({ error: 'access_denied' })
    const session = await app.webSignIn('late')
    await expect(
      approveConsent(app.deps, { requestId: s.requestId, session, approvedScopes: ['quests:read'], ip: IP, delegationAgreed: true }),
    ).rejects.toBeInstanceOf(ConsentRequestGone)
  })

  it('expires an unanswered request after 10 minutes', async () => {
    const s = await startSignIn(['quests:read'])
    tick(600)
    expect(await getConsentRequest(app.deps.db, s.requestId, now)).toBeNull()
  })
})

describe('disconnect from the web (UC-06, spec §5.5)', () => {
  it('revokes every grant of the agent: tokens stop, refresh fails, and it is audited', async () => {
    const a = await signIn('leaver')
    const b = await signIn('leaver', ['quests:read'])
    const [grant] = await app.deps.db.select().from(oauthGrants)
    const accountId = grant.accountId
    const agents = await listConnectedAgents(app.deps.db, accountId)
    expect(agents).toHaveLength(1)
    expect(agents[0]).toMatchObject({ clientId: agent.clientId, clientDomain: 'fake-agent.test', scopes: ['quests:read', 'profile:read'] })

    const subjectId = (await app.deps.db.query.accounts.findFirst({ where: (t, { eq }) => eq(t.id, accountId) }))!.subjectId
    expect(await disconnectAgent(app.deps.db, { id: accountId, subjectId }, agent.clientId, new Date(now * 1000))).toBe(2)

    for (const t of [a.tokens, b.tokens]) {
      expect((await me(t.access_token)).status).toBe(401)
      expect(await (await app.fetch(await agent.refresh(ORIGIN, t.refresh_token))).json()).toMatchObject({ error: 'invalid_grant' })
    }
    expect(await listConnectedAgents(app.deps.db, accountId)).toEqual([])
    const g = await grantOf(accountId)
    expect(g.revokedReason).toBe('user_disconnected')
    const audit = await app.deps.db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.eventType, 'agent.disconnected'), eq(auditEvents.subjectId, subjectId)))
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ actorType: 'user', actorId: accountId, targetType: 'client', targetId: agent.clientId, metadata: { grants: 2 } })
  })

  it('marks scopes granted before on the next consent', async () => {
    const first = await signIn('again', ['quests:read'])
    const s = await startSignIn(['quests:read', 'profile:read'])
    const { consentView } = await import('@/server/oauth/consent')
    const req = (await getConsentRequest(app.deps.db, s.requestId, now))!
    const accountId = (await app.deps.db.select().from(oauthGrants))[0].accountId
    const view = await consentView(app.deps.db, req, accountId)
    expect(view).toMatchObject({ clientDomain: 'fake-agent.test', clientName: 'Fake Agent', previouslyGranted: ['quests:read'], hasAccount: true })
    expect(first.tokens.scope).toBe('quests:read')
  })
})
