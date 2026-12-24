import { readFileSync } from 'node:fs'

import { expect, test, type Page } from '@playwright/test'
import { createPublicClient, formatEther, http, type Address } from 'viem'

import ko from '../../src/i18n/ko.json'
import { FakeAgent, readCallback, type TokenSet } from '../fake-agent/agent'

import { AGENT_KEYS_FILE, AGENT_OPTIONS, ANVIL_URL, CALLBACK, E2E_ORIGIN } from './env'

// Wallet balances at level 2 (design §18.8): an agent connected before `wallet:read` existed is
// refused, the User agrees again, the agent reads the balances, and the web page shows them. Base
// Sepolia's ETH and the badge come from Anvil; the rest is the fake provider.

test.use({ extraHTTPHeaders: { 'x-forwarded-for': '203.0.113.41' } })

let agent: FakeAgent
test.beforeAll(async () => {
  agent = await FakeAgent.restore(AGENT_OPTIONS, JSON.parse(readFileSync(AGENT_KEYS_FILE, 'utf8')))
})

async function connect(page: Page, scopes: string[], signUpAs?: string): Promise<TokenSet> {
  const { verifier, challenge } = await FakeAgent.pkce()
  const state = `st-${crypto.randomUUID()}`
  let resolveCallback!: (url: string) => void
  const callback = new Promise<string>((r) => (resolveCallback = r))
  await page.unrouteAll()
  await page.route(`${CALLBACK}**`, async (route) => {
    resolveCallback(route.request().url())
    await route.fulfill({ status: 200, contentType: 'text/plain', body: 'You can close this window.' })
  })
  await page.goto(agent.authorizeUrl(E2E_ORIGIN, { scopes, state, challenge, redirectUri: CALLBACK }))
  if (signUpAs) {
    await page.getByLabel(ko.auth.testUserName).fill(signUpAs)
    await page.getByRole('button', { name: ko.auth.signInTest }).click()
    await page.getByRole('checkbox', { name: ko.delegation.agree }).check()
  } else {
    await expect(page.getByRole('checkbox', { name: new RegExp(ko.scopes['wallet:read'].slice(0, 20)) })).toBeChecked()
  }
  await page.getByRole('button', { name: ko.consent.approve, exact: true }).click()
  const cb = readCallback(await callback, { issuer: E2E_ORIGIN, state })
  if (!('code' in cb)) throw new Error(`sign-in failed: ${cb.error}`)
  const res = await fetch(await agent.exchangeCode(E2E_ORIGIN, cb.code, verifier, { redirectUri: CALLBACK }))
  expect(res.status).toBe(200)
  return (await res.json()) as TokenSet
}

let sid = 0
const call = async (method: 'GET' | 'POST', path: string, accessToken: string) =>
  fetch(await agent.request(`${E2E_ORIGIN}${path}`, E2E_ORIGIN, { method, accessToken, sid: `wallet-${++sid}`, userId: 'e2e-wallet-user' }))

test('an older connection agrees to wallet:read, then the agent and the web show the same balances', async ({ page }) => {
  test.setTimeout(150_000)
  const old = await connect(page, ['quests:read', 'quests:execute', 'profile:read'], 'wallet-user')
  const refused = await call('GET', '/api/v1/wallet/balances', old.access_token)
  expect(refused.status).toBe(403)
  expect(refused.headers.get('www-authenticate')).toContain('scope="wallet:read"')
  // Joining gives the wallet a badge and leaves it a gas-reduced ETH balance on Anvil.
  expect((await call('POST', '/api/v1/quests/mint-badge/participations', old.access_token)).status).toBe(200)

  const tokens = await connect(page, ['quests:read', 'quests:execute', 'profile:read', 'wallet:read'])
  const res = await call('GET', '/api/v1/wallet/balances', tokens.access_token)
  expect(res.status).toBe(200)
  const body = await res.json()
  expect(body.unavailable).toEqual([])
  const of = (chain: string, symbol: string) =>
    body.balances.find((b: { chain: { key: string }; symbol: string }) => b.chain.key === chain && b.symbol === symbol).amount as string
  const onChain = formatEther(await createPublicClient({ transport: http(ANVIL_URL) }).getBalance({ address: body.wallet_address as Address }))
  expect(Number(onChain)).toBeGreaterThan(0.9)
  expect(of('base-sepolia', 'ETH')).toBe(onChain)
  expect(of('base-sepolia', 'AQB')).toBe('1')

  await page.goto('/ko/me')
  await expect(page.getByRole('heading', { name: ko.me.balances })).toBeVisible()
  const shown = (chain: string, symbol: string) => page.locator(`[data-balance-chain="${chain}"][data-balance-symbol="${symbol}"]`)
  // React keeps a hidden copy while it streams; exactly one must remain for agents that read the DOM.
  await expect(shown('base-sepolia', 'ETH')).toHaveCount(1)
  for (const [chain, symbol] of [['base-sepolia', 'ETH'], ['base-sepolia', 'AQB'], ['arbitrum-sepolia', 'USDC']]) {
    await expect(shown(chain, symbol)).toHaveAttribute('data-balance-amount', of(chain, symbol))
    await expect(shown(chain, symbol).getByText(of(chain, symbol), { exact: true })).toBeVisible()
  }
})

test('the page works when the wallet provider is down, and does not show zero', async ({ page }) => {
  await connect(page, ['profile:read'], 'nobalance-user')
  await page.goto('/ko/me')
  const eth = page.locator('[data-balance-chain="base-sepolia"][data-balance-symbol="ETH"]')
  await expect(eth).toHaveCount(1)
  await expect(eth.getByText(ko.me.balanceUnavailable)).toBeVisible()
  await expect(eth).not.toHaveAttribute('data-balance-amount')
  await expect(page.getByText('100', { exact: true })).toBeVisible()
  await expect(page.getByRole('listitem').filter({ hasText: '배지 민팅' })).toBeVisible()
})
