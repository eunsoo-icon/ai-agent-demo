import { expect, vi } from 'vitest'

import type { Account } from '@/server/accounts/service'
import { decideDeviceRequest, DEVICE_CLIENT_ID, DEVICE_GRANT_TYPE, normalizeUserCode } from '@/server/oauth/device'

import { FakeAgent } from '../fake-agent/agent'

import { createTestAccount } from './accounts'
import { createTestApp, hostAgents, ORIGIN } from './app'

// An agent without Poppy support, and the User who answers it (design §18.7).

export const NOW = Math.floor(new Date('2027-02-01T00:00:00Z').getTime() / 1000)
export const ALL = ['quests:read', 'quests:execute', 'profile:read', 'wallet:read']
export const IP = '203.0.113.7'

export interface Codes {
  device_code: string
  user_code: string
  verification_uri_complete: string
  expires_in: number
  interval: number
}
type Approval = { scopes?: string[]; duration?: string; confirmed?: boolean } | null

export const errorOf = async (r: Response) => ((await r.json()) as { error: string }).error

export async function deviceHarness() {
  const logged: string[] = []
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, m).mockImplementation((...a) => void logged.push(a.map(String).join(' ')))
  }
  let now = NOW
  const agent = await FakeAgent.create()
  agent.now = () => now
  const app = await createTestApp(hostAgents(agent), { now })
  const alice = await createTestAccount(app.deps.db, 'alice', new Date(now * 1000))

  const post = (path: string, body: Record<string, string>, headers: Record<string, string> = {}) =>
    app.fetch(new Request(`${ORIGIN}/api/v1/device/${path}`, { method: 'POST', body: new URLSearchParams(body), headers }))
  const start = (over: Record<string, string> = {}, headers = {}) =>
    post('code', { client_id: DEVICE_CLIENT_ID, scope: ALL.join(' '), agent_name: 'Pickle', ...over }, headers)
  const poll = (deviceCode: string, headers = {}) =>
    post('token', { grant_type: DEVICE_GRANT_TYPE, client_id: DEVICE_CLIENT_ID, device_code: deviceCode }, headers)
  const get = (path: string, token: string, headers = {}) =>
    app.fetch(new Request(`${ORIGIN}/api/v1${path}`, { headers: { authorization: `Bearer ${token}`, ...headers } }))
  const begin = async (over = {}) => (await (await start(over)).json()) as Codes
  const decide = (codes: Codes, approval: Approval = {}, account: Account = alice) =>
    decideDeviceRequest(app.deps, {
      userCode: normalizeUserCode(codes.user_code)!,
      account,
      ip: IP,
      approval: approval && { scopes: ALL, duration: 'hour', confirmed: true, ...approval },
    })
  const connect = async (approval: Approval = {}, over = {}) => {
    const codes = await begin(over)
    await decide(codes, approval)
    const res = await poll(codes.device_code)
    expect(res.status).toBe(200)
    return (await res.json()) as { access_token: string; expires_in: number; scope: string; note: string }
  }
  return {
    app,
    agent,
    alice,
    logged,
    post,
    start,
    poll,
    get,
    begin,
    decide,
    connect,
    clock: () => now,
    tick: (sec: number) => app.setNow((now += sec)),
    close: async () => {
      vi.restoreAllMocks()
      await app.close()
    },
  }
}
