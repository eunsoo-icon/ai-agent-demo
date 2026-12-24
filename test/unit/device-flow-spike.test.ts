import { beforeEach, describe, expect, it } from 'vitest'

// The throwaway A2-07 test service (test/live/device-flow). A wrong answer here would be read as
// "Pickle cannot do device flow", so the protocol behaviour is pinned.
import { CODE_TTL_SEC, createApp, memoryStore, TOKEN_TTL_SEC } from '../live/device-flow/app.mjs'

const ORIGIN = 'https://demo.example'
const GRANT = 'urn:ietf:params:oauth:grant-type:device_code'

let t = 1_000_000
let logs: string[]
let app: (r: Request, origin: string) => Promise<Response>

beforeEach(() => {
  t = 1_000_000
  logs = []
  const now = () => t
  app = createApp({ store: memoryStore(now), now, log: (e: string, f: unknown) => void logs.push(`${e} ${JSON.stringify(f)}`) })
})

const send = (path: string, init?: RequestInit) => app(new Request(ORIGIN + path, init), ORIGIN)
const post = (path: string, body: Record<string, string>) => send(path, { method: 'POST', body: new URLSearchParams(body) })
const start = async (scope = 'demo:read demo:write', client_id = 'pickle') => (await post('/oauth/device_authorization', { client_id, scope })).json()
const poll = async (device_code: string, client_id = 'pickle') => {
  const r = await post('/oauth/token', { grant_type: GRANT, device_code, client_id })
  return { status: r.status, body: await r.json() }
}
const decide = (user_code: string, decision: string) => post('/device', { user_code, decision })
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` })

async function signIn(scope?: string) {
  const d = await start(scope)
  const page = await (await decide(d.user_code, 'approve')).text()
  return { d, page, token: (await poll(d.device_code)).body.access_token as string }
}

describe('device flow test service', () => {
  it('goes from code to approval to a signed-in read and write', async () => {
    const d = await start()
    expect(d.user_code).toMatch(/^[B-Z]{4}-[B-Z]{4}$/)
    expect((await poll(d.device_code)).body.error).toBe('authorization_pending')
    const page = await (await decide(d.user_code, 'approve')).text()
    t += 5
    const { status, body } = await poll(d.device_code)
    expect(status).toBe(200)
    const read = await (await send('/v1/balance', { headers: bearer(body.access_token) })).json()
    expect(read).toMatchObject({ amount: '12.5', memo: null })
    expect(page).toContain(read.receipt_code)
    const put = await send('/v1/memo', { method: 'PUT', headers: { ...bearer(body.access_token), 'Content-Type': 'application/json' }, body: '{"text":"hi"}' })
    expect(put.status).toBe(200)
    expect((await (await send('/v1/balance', { headers: bearer(body.access_token) })).json()).memo).toBe('hi')
  })

  it('answers slow_down to fast polling and adds 5 seconds each time', async () => {
    const d = await start()
    await poll(d.device_code)
    t += 4
    expect((await poll(d.device_code)).body.error).toBe('slow_down')
    t += 9
    expect((await poll(d.device_code)).body.error).toBe('slow_down')
    t += 15
    expect((await poll(d.device_code)).body.error).toBe('authorization_pending')
  })

  it('answers access_denied after a denial, and a decision is final', async () => {
    const d = await start()
    await decide(d.user_code, 'deny')
    expect((await decide(d.user_code, 'approve')).status).toBe(400)
    expect((await poll(d.device_code)).body.error).toBe('access_denied')
  })

  it('answers expired_token after the code expires, even if it was approved', async () => {
    const d = await start()
    await decide(d.user_code, 'approve')
    t += CODE_TTL_SEC
    expect((await poll(d.device_code)).body.error).toBe('expired_token')
  })

  it('refuses approval of an expired code', async () => {
    const d = await start()
    t += CODE_TTL_SEC
    expect((await decide(d.user_code, 'approve')).status).toBe(400)
  })

  it('issues one token per code, only to the client that started', async () => {
    const d = await start()
    await decide(d.user_code, 'approve')
    expect((await poll(d.device_code, 'someone-else')).body.error).toBe('invalid_grant')
    expect((await poll(d.device_code)).status).toBe(200)
    t += 5
    expect((await poll(d.device_code)).body.error).toBe('invalid_grant')
  })

  it('opening the complete link does not approve by itself', async () => {
    const d = await start()
    expect((await send(new URL(d.verification_uri_complete).pathname + new URL(d.verification_uri_complete).search)).status).toBe(200)
    expect((await poll(d.device_code)).body.error).toBe('authorization_pending')
  })

  it('refuses calls without a token, with an expired token, and without the scope', async () => {
    expect((await send('/v1/balance')).status).toBe(401)
    const { token } = await signIn('demo:read')
    const put = await send('/v1/memo', { method: 'PUT', headers: { ...bearer(token), 'Content-Type': 'application/json' }, body: '{"text":"x"}' })
    expect(put.status).toBe(403)
    t += TOKEN_TTL_SEC
    expect((await send('/v1/balance', { headers: bearer(token) })).status).toBe(401)
  })

  it('refuses unknown scopes, including object prototype names', async () => {
    expect((await start('demo:read admin')).error).toBe('invalid_scope')
    expect((await start('constructor')).error).toBe('invalid_scope')
  })

  it('escapes the name the client chose', async () => {
    const d = await start('demo:read', '<img src=x>')
    const page = await (await send(`/device?user_code=${d.user_code}`)).text()
    expect(page).not.toContain('<img')
  })

  it('never logs codes or tokens', async () => {
    const { d, token } = await signIn()
    await send(`/device?user_code=${d.user_code}`)
    await send('/v1/balance', { headers: bearer(token) })
    const all = logs.join('\n')
    for (const secret of [d.device_code, d.user_code, d.user_code.replace('-', ''), token]) expect(all).not.toContain(secret)
    expect(logs.length).toBeGreaterThan(4)
  })
})
