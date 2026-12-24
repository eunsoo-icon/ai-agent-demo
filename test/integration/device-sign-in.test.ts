import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { sha256 } from '@/server/crypto'
import { auditEvents, deviceAuthorizations, oauthAccessTokens, oauthGrants } from '@/server/db/schema'
import { DEVICE_CLIENT_ID, DeviceApprovalIncomplete, DeviceRequestGone, findDeviceRequest, listDeviceConnections, normalizeUserCode } from '@/server/oauth/device'

import { ORIGIN } from '../helpers/app'
import { ALL, deviceHarness, errorOf, IP, type Codes } from '../helpers/device'

// Device sign-in, from the request to the token (FR-INT-14; design §18.7; T-07-h…j, n).

let h: Awaited<ReturnType<typeof deviceHarness>>
beforeEach(async () => {
  h = await deviceHarness()
})
afterEach(() => h.close())

describe('the whole flow', () => {
  it('start, approve, collect, read balances; secrets are stored as hashes only and never h.logged (T-07-n)', async () => {
    const res = await h.start()
    expect(res.headers.get('cache-control')).toBe('no-store')
    const codes = (await res.json()) as Codes
    expect(codes).toMatchObject({ expires_in: 600, interval: 5, verification_uri: `${ORIGIN}/device` })
    expect(codes.user_code).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/)
    expect(codes.verification_uri_complete).toBe(`${ORIGIN}/device?user_code=${codes.user_code}`)
    await h.decide(codes)
    // Approved but not collected: no connection yet (design §18.7.6).
    expect(await listDeviceConnections(h.app.deps.db, h.alice.id, new Date(h.clock() * 1000))).toHaveLength(0)

    const t = await (await h.poll(codes.device_code)).json()
    expect(t).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: ALL.join(' ') })
    expect(t.note).toContain('reuse it until it expires')
    const balances = await h.get('/wallet/balances', t.access_token)
    expect(balances.status).toBe(200)
    expect((await balances.json()).wallet_address).toBe(h.alice.walletAddress)
    expect((await h.get('/me', t.access_token)).status).toBe(200)

    const stored = JSON.stringify([
      await h.app.deps.db.select().from(deviceAuthorizations),
      await h.app.deps.db.select().from(oauthAccessTokens),
      await h.app.deps.db.select().from(oauthGrants),
      await h.app.deps.db.select().from(auditEvents),
    ])
    for (const secret of [codes.device_code, codes.user_code, codes.user_code.replace('-', ''), t.access_token]) {
      expect(stored).not.toContain(secret)
      expect(h.logged.join('\n')).not.toContain(secret)
    }
    expect(h.logged.join('\n')).toContain('token issued')
    const audit = await h.app.deps.db.select().from(auditEvents).where(eq(auditEvents.eventType, 'agent.connected'))
    expect(audit).toHaveLength(1)
  })

  it('the agent can end its own connection, and only with a device token', async () => {
    const t = await h.connect()
    expect((await h.post('revoke', { token: 'aq_dt_nope' })).status).toBe(200)
    expect((await h.get('/me', t.access_token)).status).toBe(200)
    expect((await h.post('revoke', { token: t.access_token })).status).toBe(200)
    expect((await h.get('/me', t.access_token)).status).toBe(401)
  })
})

describe('T-07-h: two kinds of token never stand in for each other', () => {
  it('refuses a device token together with a Poppy Session', async () => {
    const t = await h.connect()
    const res = await h.app.fetch(await h.agent.request(`${ORIGIN}/api/v1/me`, ORIGIN, { accessToken: t.access_token, sid: 's1', userId: 'u' }))
    expect(res.status).toBe(400)
    expect(await errorOf(res)).toBe('invalid_request')
  })

  it('checks the kind in the database, not just the prefix', async () => {
    const t = await h.connect()
    const [grant] = await h.app.deps.db.select().from(oauthGrants)
    // The same row as a Poppy connection: the device lookup must not find it.
    await h.app.deps.db.update(oauthGrants).set({ kind: 'poppy', expiresAt: null }).where(eq(oauthGrants.id, grant.id))
    expect((await h.get('/me', t.access_token)).status).toBe(401)
    // A device connection's token under the other lookup.
    await h.app.deps.db.update(oauthGrants).set({ kind: 'device', expiresAt: new Date((h.clock() + 3600) * 1000) }).where(eq(oauthGrants.id, grant.id))
    expect(await h.app.deps.tokens!.lookup(t.access_token, h.clock())).toBeNull()
    expect(await h.app.deps.tokens!.lookupDevice(t.access_token, h.clock())).toMatchObject({ accountId: h.alice.id })
    // And the prefix must agree too: a token of the other shape on a device connection is not one.
    await h.app.deps.db.insert(oauthAccessTokens).values({
      tokenHash: sha256('aq_at_other'), grantId: grant.id, clientId: grant.clientId, scopes: ALL, createdAt: new Date(h.clock() * 1000), expiresAt: new Date((h.clock() + 3600) * 1000),
    })
    expect(await h.app.deps.tokens!.lookupDevice('aq_at_other', h.clock())).toBeNull()
  })

  it('a token without the device prefix still needs a Session', async () => {
    const res = await h.get('/me', 'aq_at_whatever')
    expect(res.status).toBe(400)
    expect(await errorOf(res)).toBe('invalid_session')
  })

  it('refuses the token in the URL', async () => {
    const t = await h.connect()
    expect((await h.get(`/me?access_token=${t.access_token}`, t.access_token)).status).toBe(400)
  })
})

describe('T-07-i: approval', () => {
  it('looking at the request changes nothing', async () => {
    const codes = await h.begin()
    const read = () => h.app.deps.db.select().from(deviceAuthorizations)
    const before = await read()
    for (let i = 0; i < 20; i++) {
      expect(await findDeviceRequest(h.app.deps, normalizeUserCode(codes.user_code)!, { ip: IP, accountId: h.alice.id })).toMatchObject({
        state: 'pending', agentName: 'Pickle', scopes: ALL,
      })
    }
    expect(await read()).toEqual(before)
  })

  it.each([
    ['the confirmation', { confirmed: false }],
    ['a scope', { scopes: [] }],
    ['a scope that was asked for', { scopes: ['profile:write'] }],
    ['an offered duration', { duration: 'year' }],
    ['a real duration name', { duration: 'toString' }],
  ])('needs %s', async (_what, approval) => {
    const codes = await h.begin()
    await expect(h.decide(codes, approval)).rejects.toBeInstanceOf(DeviceApprovalIncomplete)
    expect(await errorOf(await h.poll(codes.device_code))).toBe('authorization_pending')
  })

  it('is final: one answer per request, then the link says processed', async () => {
    const codes = await h.begin()
    await h.decide(codes, null)
    await expect(h.decide(codes)).rejects.toBeInstanceOf(DeviceRequestGone)
    expect(await findDeviceRequest(h.app.deps, normalizeUserCode(codes.user_code)!, { ip: IP })).toEqual({ state: 'processed' })
    expect(await errorOf(await h.poll(codes.device_code))).toBe('access_denied')
  })
})

describe('T-07-j: polling', () => {
  it('pending, slow_down with a longer interval, then the token', async () => {
    const codes = await h.begin()
    expect(await errorOf(await h.poll(codes.device_code))).toBe('authorization_pending')
    h.tick(3)
    expect(await errorOf(await h.poll(codes.device_code))).toBe('slow_down')
    h.tick(5) // fine for 5 s, too early for the new 10 s
    expect(await errorOf(await h.poll(codes.device_code))).toBe('slow_down')
    h.tick(14) // 15 s now; one second early is tolerated
    expect(await errorOf(await h.poll(codes.device_code))).toBe('authorization_pending')
    await h.decide(codes)
    h.tick(15)
    expect((await h.poll(codes.device_code)).status).toBe(200)
  })

  it('gives the token once, also to two polls at the same time', async () => {
    const codes = await h.begin()
    await h.decide(codes)
    const both = await Promise.all([h.poll(codes.device_code), h.poll(codes.device_code)])
    expect(both.map((r) => r.status).sort()).toEqual([200, 400])
    expect(await h.app.deps.db.select().from(oauthGrants)).toHaveLength(1)
    h.tick(10)
    expect(await errorOf(await h.poll(codes.device_code))).toBe('invalid_grant')
  })

  it('expires after 10 minutes, with a minute to collect an approval', async () => {
    const [late, unanswered] = [await h.begin(), await h.begin()]
    h.tick(599)
    await h.decide(late)
    h.tick(1)
    await expect(h.decide(unanswered)).rejects.toBeInstanceOf(DeviceRequestGone)
    expect(await errorOf(await h.poll(unanswered.device_code))).toBe('expired_token')
    h.tick(58)
    expect((await h.poll(late.device_code)).status).toBe(200)
    const missed = await h.begin()
    await h.decide(missed)
    h.tick(660)
    expect(await errorOf(await h.poll(missed.device_code))).toBe('expired_token')
  })

  it('refuses unknown codes and other grant types', async () => {
    expect(await errorOf(await h.poll('aq_dc_nope'))).toBe('invalid_grant')
    expect(await errorOf(await h.post('token', { grant_type: 'authorization_code', client_id: DEVICE_CLIENT_ID, device_code: 'x' }))).toBe('unsupported_grant_type')
    expect(await errorOf(await h.post('code', { client_id: 'someone', scope: 'quests:read' }))).toBe('invalid_client')
  })
})

