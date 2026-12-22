import { readFileSync } from 'node:fs'

import { expect, test, type Page } from '@playwright/test'

import { FakeAgent, readCallback, type TokenSet } from '../fake-agent/agent'

import { AGENT_KEYS_FILE, AGENT_OPTIONS, CALLBACK, E2E_ORIGIN } from './env'

// Level 2 (design §13.2, §15 P3): the fake agent signs in through a real browser. The User signs in
// with the fake provider, consents (with the signing delegation on first sign-up), and the agent
// exchanges the code, calls the API, and is refused after the User disconnects it on the web.
// Selectors are roles and visible text only (design §8.5 rule 6).

let agent: FakeAgent

test.beforeAll(async () => {
  agent = await FakeAgent.restore(AGENT_OPTIONS, JSON.parse(readFileSync(AGENT_KEYS_FILE, 'utf8')))
})

/** Opens the agent's authorize URL and returns a promise of the callback URL the browser reaches. */
async function startSignIn(page: Page, scopes: string[]) {
  const { verifier, challenge } = await FakeAgent.pkce()
  const state = `st-${crypto.randomUUID()}`
  let resolveCallback: (url: string) => void
  const callback = new Promise<string>((r) => (resolveCallback = r))
  // The agent's loopback listener (RFC 8252 §7.3).
  await page.route(`${CALLBACK}**`, async (route) => {
    resolveCallback(route.request().url())
    await route.fulfill({ status: 200, contentType: 'text/plain', body: 'You can close this window.' })
  })
  await page.goto(agent.authorizeUrl(E2E_ORIGIN, { scopes, state, challenge, redirectUri: CALLBACK }))
  return { verifier, state, callback }
}

const call = async (path: string, accessToken: string, sid: string) =>
  fetch(await agent.request(`${E2E_ORIGIN}${path}`, E2E_ORIGIN, { accessToken, sid, userId: 'e2e-poppy-user' }))

test('sign-up through the agent, token use, and refusal after disconnect', async ({ page }) => {
  const { verifier, state, callback } = await startSignIn(page, ['quests:read', 'profile:read'])

  await expect(page).toHaveURL(/\/ko\/oauth\/consent\?request=/)
  await expect(page.getByRole('heading', { name: /Fake Agent/ })).toBeVisible()
  await expect(page.getByText('fake-agent.test', { exact: true })).toBeVisible()

  await page.getByLabel('테스트 사용자 이름').fill('e2e-user')
  await page.getByRole('button', { name: '테스트 사용자로 로그인' }).click()

  await expect(page.getByText('e2e-user@example.test')).toBeVisible()
  await expect(page.getByRole('checkbox', { name: /내 퀘스트 진행 상태/ })).toBeChecked()
  await page.getByRole('checkbox', { name: '위 내용에 동의합니다' }).check()
  await page.getByRole('button', { name: '연결', exact: true }).click()

  const cb = readCallback(await callback, { issuer: E2E_ORIGIN, state })
  if (!('code' in cb)) throw new Error(`sign-in failed: ${cb.error}`)

  const tokenRes = await fetch(await agent.exchangeCode(E2E_ORIGIN, cb.code, verifier, { redirectUri: CALLBACK }))
  expect(tokenRes.status).toBe(200)
  const tokens = (await tokenRes.json()) as TokenSet
  expect(tokens.scope).toBe('quests:read profile:read')

  const me = await call('/api/v1/me', tokens.access_token, 'e2e-1')
  expect(me.status).toBe(200)
  expect(await me.json()).toMatchObject({ points_balance: 100, chain: { id: 84532 } })

  // The User sees the account and the connected agent on the web, and disconnects it.
  await page.goto('/ko/me')
  await expect(page.getByText('100', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: '연결된 에이전트' }).click()
  await expect(page.getByRole('heading', { name: 'Fake Agent' })).toBeVisible()
  await page.getByRole('checkbox', { name: /연결을 끊으면/ }).check()
  await page.getByRole('button', { name: '연결 끊기' }).click()
  await expect(page.getByText('연결된 에이전트가 없습니다.')).toBeVisible()

  const after = await call('/api/v1/me', tokens.access_token, 'e2e-2')
  expect(after.status).toBe(401)
  const refresh = await fetch(await agent.refresh(E2E_ORIGIN, tokens.refresh_token))
  expect(await refresh.json()).toMatchObject({ error: 'invalid_grant' })
})

test('decline sends the agent access_denied with iss and state', async ({ page }) => {
  const { state, callback } = await startSignIn(page, ['quests:read'])
  await page.getByRole('button', { name: '거부' }).click()
  expect(readCallback(await callback, { issuer: E2E_ORIGIN, state })).toMatchObject({ error: 'access_denied' })
})

test('the consent page is not framed or cached', async ({ page }) => {
  await startSignIn(page, ['quests:read'])
  const res = await page.reload()
  expect(res?.headers()['content-security-policy']).toContain("frame-ancestors 'none'")
  expect(res?.headers()['cache-control']).toContain('no-store')
})

test('the footer shows the running version and links to its record', async ({ page }) => {
  await page.goto(`${E2E_ORIGIN}/ko`)
  // The E2E server is not a release build, so it says "dev", like GET /api/version.
  const link = page.getByRole('contentinfo').getByRole('link', { name: 'dev', exact: true })
  await expect(link).toHaveAttribute('href', '/api/version')
})
