import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { FakeIdentityProvider, PrivyIdentityProvider } from '@/server/auth/identity'
import { handleCreateWebSession, handleDeleteWebSession } from '@/server/auth/sessionRoute'
import { readWebSession } from '@/server/auth/webSession'
import { webSessions } from '@/server/db/schema'

import { createTestAccount } from '../helpers/accounts'
import { createTestApp, ORIGIN, type TestApp } from '../helpers/app'

// POST/DELETE /api/web/session (design §4.2): login token in, HttpOnly cookie out, own origin only.

const NOW = Math.floor(new Date('2027-02-01T00:00:00Z').getTime() / 1000)
let app: TestApp

beforeEach(async () => {
  app = await createTestApp(async () => {
    throw new Error('no agents here')
  }, { now: NOW })
})

afterEach(async () => {
  await app.close()
})

const post = (body: unknown, origin: string | null = ORIGIN) =>
  app.fetch(
    new Request(`${ORIGIN}/api/web/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
      body: JSON.stringify(body),
    }),
  )

function cookieOf(res: Response): { name: string; value: string; attrs: string } {
  const raw = res.headers.get('set-cookie')!
  const [pair, ...attrs] = raw.split('; ')
  const [name, value] = pair.split('=')
  return { name, value, attrs: attrs.join('; ') }
}

describe('web session', () => {
  it('turns a login token into an HttpOnly, Secure, SameSite=Lax __Host- cookie', async () => {
    const res = await post({ token: 'fake-login:web-user' })
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ has_account: false })
    const c = cookieOf(res)
    expect(c.name).toBe('__Host-aq_session')
    expect(c.attrs).toBe('Path=/; Max-Age=604800; HttpOnly; SameSite=Lax; Secure')
    const s = await readWebSession(app.deps.db, app.deps.identity.realm, c.value, new Date(NOW * 1000))
    expect(s).toMatchObject({ privyUserId: 'did:privy:fake-web-user', accountId: null })
    // Only the hash is stored.
    const rows = await app.deps.db.select().from(webSessions)
    expect(JSON.stringify(rows)).not.toContain(c.value)
  })

  it('links the session to an existing account', async () => {
    const account = await createTestAccount(app.deps.db, 'has-one', new Date(NOW * 1000))
    const res = await post({ token: 'fake-login:has-one' })
    expect(await res.json()).toEqual({ has_account: true })
    expect(await readWebSession(app.deps.db, app.deps.identity.realm, cookieOf(res).value, new Date(NOW * 1000))).toMatchObject({ accountId: account.id })
  })

  it('refuses other origins and a missing Origin (login CSRF)', async () => {
    for (const origin of ['https://evil.example', null]) {
      const res = await post({ token: 'fake-login:web-user' }, origin)
      expect(res.status).toBe(400)
      expect(res.headers.get('set-cookie')).toBeNull()
    }
  })

  it('refuses a bad login token', async () => {
    const res = await post({ token: 'not-a-token' })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: 'invalid_request' })
    expect(res.headers.get('set-cookie')).toBeNull()
  })

  it('expires after 7 days', async () => {
    const c = cookieOf(await post({ token: 'fake-login:web-user' }))
    expect(await readWebSession(app.deps.db, app.deps.identity.realm, c.value, new Date((NOW + 7 * 86400 - 1) * 1000))).not.toBeNull()
    expect(await readWebSession(app.deps.db, app.deps.identity.realm, c.value, new Date((NOW + 7 * 86400) * 1000))).toBeNull()
  })

  it('signs out: deletes the session and clears the cookie', async () => {
    const c = cookieOf(await post({ token: 'fake-login:web-user' }))
    const res = await app.fetch(
      new Request(`${ORIGIN}/api/web/session`, { method: 'DELETE', headers: { Origin: ORIGIN, cookie: `${c.name}=${c.value}` } }),
    )
    expect(res.status).toBe(204)
    expect(cookieOf(res)).toMatchObject({ name: '__Host-aq_session', value: '' })
    expect(cookieOf(res).attrs).toContain('Max-Age=0')
    expect(await readWebSession(app.deps.db, app.deps.identity.realm, c.value, new Date(NOW * 1000))).toBeNull()
  })

  // Moving to another Privy app: old browsers must be signed out, not left with an unknown user id.
  describe('when the sign-in app changes', () => {
    const inRealm = (realm: string) => ({
      db: app.deps.db,
      publicOrigin: ORIGIN,
      identity: new FakeIdentityProvider(realm),
      now: () => NOW,
    })
    const signIn = async (realm: string) =>
      cookieOf(
        await handleCreateWebSession(
          new Request(`${ORIGIN}/api/web/session`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
            body: JSON.stringify({ token: 'fake-login:web-user' }),
          }),
          inRealm(realm),
        ),
      )
    const read = (realm: string, token: string) => readWebSession(app.deps.db, realm, token, new Date(NOW * 1000))

    it('ends sessions made with the old app and accepts a new sign-in', async () => {
      const old = await signIn('privy:old-app')
      expect(await read('privy:old-app', old.value)).not.toBeNull()
      expect(await read('privy:new-app', old.value)).toBeNull()
      const fresh = await signIn('privy:new-app')
      expect(await read('privy:new-app', fresh.value)).toMatchObject({ privyUserId: 'did:privy:fake-web-user' })
    })

    it('signs out only the session of the current app', async () => {
      const c = await signIn('privy:new-app')
      const signOut = (realm: string) =>
        handleDeleteWebSession(
          new Request(`${ORIGIN}/api/web/session`, { method: 'DELETE', headers: { Origin: ORIGIN, cookie: `${c.name}=${c.value}` } }),
          inRealm(realm),
        )
      await signOut('privy:other-app')
      expect(await read('privy:new-app', c.value)).not.toBeNull()
      await signOut('privy:new-app')
      expect(await read('privy:new-app', c.value)).toBeNull()
    })

    it('takes the realm from the Privy app id', () => {
      const client = {} as ConstructorParameters<typeof PrivyIdentityProvider>[0]
      expect(new PrivyIdentityProvider(client, 'app-a').realm).toBe('privy:app-a')
      expect(new PrivyIdentityProvider(client, 'app-b').realm).toBe('privy:app-b')
    })
  })
})
