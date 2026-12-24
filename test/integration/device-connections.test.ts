import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { LIMITS } from '../../config/limits'

import type { Account } from '@/server/accounts/service'
import { sha256 } from '@/server/crypto'
import { accounts, deviceAuthorizations, oauthAccessTokens, oauthGrants, settings } from '@/server/db/schema'
import { disconnectDevice, findDeviceRequest, listDeviceConnections, MAX_DEVICE_CONNECTIONS, normalizeUserCode } from '@/server/oauth/device'
import { listConnectedAgents } from '@/server/oauth/grants'
import { cleanupExpired } from '@/server/ops/cron'

import { createTestAccount } from '../helpers/accounts'
import { ORIGIN } from '../helpers/app'
import { ALL, deviceHarness, errorOf, IP } from '../helpers/device'

// What a device connection can do, how it ends, and limits (FR-INT-14; design §18.7; T-07-k…n).

let h: Awaited<ReturnType<typeof deviceHarness>>
beforeEach(async () => {
  h = await deviceHarness()
})
afterEach(() => h.close())

describe('T-07-k: what a connection can do, and when it stops', () => {
  it.each(['', 'profile:write', 'quests:read profile:write', 'admin'])('refuses the scope "%s"', async (scope) => {
    expect(await errorOf(await h.start({ scope }))).toBe('invalid_scope')
  })

  it('grants only what the User left ticked', async () => {
    const t = await h.connect({ scopes: ['quests:read', 'wallet:read'] }, { scope: 'quests:read profile:read' })
    expect(t.scope).toBe('quests:read')
    expect((await h.get('/quests', t.access_token)).status).toBe(200)
    const refused = await h.get('/wallet/balances', t.access_token)
    expect(refused.status).toBe(403)
    expect(refused.headers.get('www-authenticate')).toContain('scope="wallet:read"')
  })

  it('never uses a scope outside the device list, even if one is stored', async () => {
    const t = await h.connect()
    await h.app.deps.db.update(oauthGrants).set({ scopes: [...ALL, 'profile:write'] })
    await h.app.deps.db.update(oauthAccessTokens).set({ scopes: [...ALL, 'profile:write'] })
    const res = await h.app.fetch(
      new Request(`${ORIGIN}/api/v1/me/referrer`, { method: 'PUT', headers: { authorization: `Bearer ${t.access_token}`, 'content-type': 'application/json' }, body: '{"code":"ABCD2345"}' }),
    )
    expect(res.status).toBe(403)
  })

  it.each([['hour', 3600], ['month', 30 * 86400]])('lasts as long as the User chose: %s', async (duration, sec) => {
    const t = await h.connect({ duration })
    expect(t.expires_in).toBe(sec)
    h.tick(sec - 1)
    expect((await h.get('/me', t.access_token)).status).toBe(200)
    h.tick(1)
    expect((await h.get('/me', t.access_token)).status).toBe(401)
    expect(await listDeviceConnections(h.app.deps.db, h.alice.id, new Date(h.clock() * 1000))).toHaveLength(0)
  })

  it('stops when the account is gone', async () => {
    const t = await h.connect()
    await h.app.deps.db.delete(accounts).where(eq(accounts.id, h.alice.id))
    expect((await h.get('/me', t.access_token)).status).toBe(401)
    expect(await h.app.deps.db.select().from(deviceAuthorizations)).toHaveLength(0)
  })

  it('stops with the operator switch, which leaves Poppy alone', async () => {
    const t = await h.connect()
    const codes = await h.begin()
    await h.app.deps.db.insert(settings).values({ key: 'device_sign_in_disabled', value: true })
    for (const res of [await h.get('/me', t.access_token), await h.start(), await h.poll(codes.device_code)]) {
      expect(res.status).toBe(503)
      expect(res.headers.get('retry-after')).toBe('3600')
    }
    expect((await h.app.fetch(await h.agent.request(`${ORIGIN}/api/v1/quests`, ORIGIN))).status).toBe(200)
  })
})

describe('T-07-l: connections', () => {
  const list = (a: Account = h.alice) => listDeviceConnections(h.app.deps.db, a.id, new Date(h.clock() * 1000))

  it('one entry each, even under the same name, and kept apart from Poppy agents', async () => {
    await h.connect()
    await h.connect({ duration: 'month' })
    expect((await list()).map((c) => c.agentName)).toEqual(['Pickle', 'Pickle'])
    expect(await listConnectedAgents(h.app.deps.db, h.alice.id)).toHaveLength(0)
  })

  it("cannot end another account's connection", async () => {
    const bob = await createTestAccount(h.app.deps.db, 'bob')
    const t = await h.connect()
    const [c] = await list()
    expect(await disconnectDevice(h.app.deps.db, bob, { grantId: c.id }, new Date(h.clock() * 1000))).toBe(0)
    expect(await disconnectDevice(h.app.deps.db, bob, 'all', new Date(h.clock() * 1000))).toBe(0)
    expect((await h.get('/me', t.access_token)).status).toBe(200)
    expect(await disconnectDevice(h.app.deps.db, h.alice, { grantId: c.id }, new Date(h.clock() * 1000))).toBe(1)
    expect((await h.get('/me', t.access_token)).status).toBe(401)
  })

  it('ends one, or all', async () => {
    const [a, b, c] = [await h.connect(), await h.connect(), await h.connect()]
    const [newest] = await h.app.deps.db.select({ id: oauthAccessTokens.grantId }).from(oauthAccessTokens).where(eq(oauthAccessTokens.tokenHash, sha256(a.access_token)))
    await disconnectDevice(h.app.deps.db, h.alice, { grantId: newest.id }, new Date(h.clock() * 1000))
    expect((await h.get('/me', a.access_token)).status).toBe(401)
    expect((await h.get('/me', b.access_token)).status).toBe(200)
    expect(await disconnectDevice(h.app.deps.db, h.alice, 'all', new Date(h.clock() * 1000))).toBe(2)
    for (const t of [b, c]) expect((await h.get('/me', t.access_token)).status).toBe(401)
  })

  it('the 11th connection ends the least recently used one', async () => {
    const tokens = []
    for (let i = 0; i < MAX_DEVICE_CONNECTIONS; i++) {
      tokens.push(await h.connect({ duration: 'month' }))
      h.tick(60)
    }
    expect((await h.get('/me', tokens[0].access_token)).status).toBe(200) // the oldest, but used just now
    h.tick(60)
    await h.connect()
    expect(await list()).toHaveLength(MAX_DEVICE_CONNECTIONS)
    expect((await h.get('/me', tokens[0].access_token)).status).toBe(200)
    expect((await h.get('/me', tokens[1].access_token)).status).toBe(401)
    expect((await h.get('/me', tokens[2].access_token)).status).toBe(200)
    expect(await h.app.deps.db.select().from(oauthGrants).where(eq(oauthGrants.revokedReason, 'superseded'))).toHaveLength(1)
  })

})

describe('T-07-m: not a Poppy sign-in', () => {
  it('is in neither metadata document, and Poppy agents are refused', async () => {
    for (const path of ['poppy.json', 'oauth-authorization-server', 'oauth-protected-resource']) {
      const body = await (await h.app.fetch(new Request(`${ORIGIN}/.well-known/${path}`))).text()
      expect(body).not.toMatch(/device/)
    }
    const codes = await h.begin()
    for (const res of [await h.start({}, { 'poppy-session': 'x' }), await h.poll(codes.device_code, { 'poppy-session': 'x' })]) {
      expect(await errorOf(res)).toBe('unauthorized_client')
    }
  })
})

describe('T-07-n: limits', () => {
  const look = (code: string, ip: string, accountId?: string) => findDeviceRequest(h.app.deps, code, { ip, accountId })

  it('stops guessing user codes per address, and per account across addresses', async () => {
    const right = normalizeUserCode((await h.begin()).user_code)!
    const wrong = right === 'BBBBBBBB' ? 'CCCCCCCC' : 'BBBBBBBB'
    const max = LIMITS.deviceCodeMissPerIp.limit
    for (let i = 0; i < max; i++) await look(wrong, IP)
    await expect(look(right, IP)).rejects.toMatchObject({ code: 'rate_limited' })
    expect(await look(right, '203.0.113.8')).toMatchObject({ state: 'pending' })
    for (let i = 0; i < LIMITS.deviceCodeMissPerAccount.limit; i++) await look(wrong, `198.51.100.${i}`, h.alice.id)
    await expect(look(right, '203.0.113.9', h.alice.id)).rejects.toMatchObject({ code: 'rate_limited' })
  })

  it('limits each connection, and new sign-ins per address', async () => {
    const t = await h.connect()
    let last = 200
    for (let i = 0; i <= LIMITS.devicePerConnection.limit; i++) last = (await h.get('/quests', t.access_token)).status
    expect(last).toBe(429)
    let res = await h.start()
    for (let i = 0; i < LIMITS.deviceStartPerIp.limit; i++) res = await h.start()
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toMatch(/^[1-9]\d*$/)
  })

  it('cron keeps an expired request for a day, then deletes it', async () => {
    await h.begin()
    await cleanupExpired(h.app.deps.db, new Date((h.clock() + 600 + 86_000) * 1000))
    expect(await h.app.deps.db.select().from(deviceAuthorizations)).toHaveLength(1)
    await cleanupExpired(h.app.deps.db, new Date((h.clock() + 600 + 86_401) * 1000))
    expect(await h.app.deps.db.select().from(deviceAuthorizations)).toHaveLength(0)
  })

})
