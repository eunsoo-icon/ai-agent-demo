import { readFileSync } from 'node:fs'

import { expect, test, type Page } from '@playwright/test'
import { createPublicClient, http, parseAbi, type Address } from 'viem'

import { FakeAgent, readCallback, type TokenSet } from '../fake-agent/agent'

import { AGENT_KEYS_FILE, AGENT_OPTIONS, ANVIL_URL, CALLBACK, CONTRACTS_FILE, E2E_ORIGIN } from './env'

// SC-02 at level 2 (design §13.2, §15 P4): the agent signs the User up, finds the quests, joins the
// badge quest, which runs on Anvil and confirms, the points show on the web, the User joins the
// swap quest with the web button, and after disconnecting, the agent is refused.
// Selectors are roles and visible text only (design §8.5 rule 6).

let agent: FakeAgent
let contracts: { badge: Address; mockDex: Address }
const chain = createPublicClient({ transport: http(ANVIL_URL) })

test.beforeAll(async () => {
  agent = await FakeAgent.restore(AGENT_OPTIONS, JSON.parse(readFileSync(AGENT_KEYS_FILE, 'utf8')))
  contracts = JSON.parse(readFileSync(CONTRACTS_FILE, 'utf8'))
})

async function signUp(page: Page, name: string, scopes: string[]): Promise<TokenSet> {
  const { verifier, challenge } = await FakeAgent.pkce()
  const state = `st-${crypto.randomUUID()}`
  let resolveCallback: (url: string) => void
  const callback = new Promise<string>((r) => (resolveCallback = r))
  await page.route(`${CALLBACK}**`, async (route) => {
    resolveCallback(route.request().url())
    await route.fulfill({ status: 200, contentType: 'text/plain', body: 'You can close this window.' })
  })
  await page.goto(agent.authorizeUrl(E2E_ORIGIN, { scopes, state, challenge, redirectUri: CALLBACK }))
  await page.getByLabel('테스트 사용자 이름').fill(name)
  await page.getByRole('button', { name: '테스트 사용자로 로그인' }).click()
  await page.getByRole('checkbox', { name: '위 내용에 동의합니다' }).check()
  await page.getByRole('button', { name: '연결', exact: true }).click()
  const cb = readCallback(await callback, { issuer: E2E_ORIGIN, state })
  if (!('code' in cb)) throw new Error(`sign-in failed: ${cb.error}`)
  const res = await fetch(await agent.exchangeCode(E2E_ORIGIN, cb.code, verifier, { redirectUri: CALLBACK }))
  expect(res.status).toBe(200)
  return (await res.json()) as TokenSet
}

let sid = 0
const call = async (method: 'GET' | 'POST', path: string, accessToken: string) =>
  fetch(await agent.request(`${E2E_ORIGIN}${path}`, E2E_ORIGIN, { method, accessToken, sid: `flow-${++sid}`, userId: 'e2e-poppy-user' }))

test('SC-02: sign up, join a quest on chain, see the points, join on the web, disconnect', async ({ page }) => {
  test.setTimeout(150_000)
  const tokens = await signUp(page, 'flow-user', ['quests:read', 'quests:execute', 'profile:read'])
  expect(tokens.scope).toBe('quests:read quests:execute profile:read')

  const me = await (await call('GET', '/api/v1/me', tokens.access_token)).json()
  const wallet = me.wallet_address as Address
  expect(me).toMatchObject({ points_balance: 100 })

  // Discover the quests.
  const list = await (await call('GET', '/api/v1/quests', tokens.access_token)).json()
  expect(list.quests.find((q: { id: string }) => q.id === 'mint-badge')).toMatchObject({ joinable: true, my_status: 'not_joined' })

  // Join: the badge is minted on Anvil and the receipt is checked before the points are given.
  const joined = await call('POST', '/api/v1/quests/mint-badge/participations', tokens.access_token)
  const p = await joined.json()
  expect(joined.status).toBe(200)
  expect(p).toMatchObject({ quest_id: 'mint-badge', status: 'confirmed', points_awarded: 100, attempt: 1 })
  const receipt = await chain.getTransactionReceipt({ hash: p.tx_hash })
  expect(receipt.status).toBe('success')
  expect(receipt.to?.toLowerCase()).toBe(contracts.badge.toLowerCase())
  const badges = await chain.readContract({
    address: contracts.badge,
    abi: parseAbi(['function balanceOf(address) view returns (uint256)']),
    functionName: 'balanceOf',
    args: [wallet],
  })
  expect(badges).toBe(1n)

  // Joining again returns the same result and sends nothing.
  const again = await call('POST', '/api/v1/quests/mint-badge/participations', tokens.access_token)
  expect(await again.json()).toMatchObject({ id: p.id, status: 'confirmed', tx_hash: p.tx_hash })
  const mine = await (await call('GET', '/api/v1/me/participations', tokens.access_token)).json()
  expect(mine.participations.map((x: { quest_id: string }) => x.quest_id).sort()).toEqual(['mint-badge', 'signup'])
  expect((await (await call('GET', '/api/v1/me', tokens.access_token)).json()).points_balance).toBe(200)

  // The web shows the points and the quest; the User joins the swap quest with the button.
  await page.goto('/ko/me')
  await expect(page.getByText('200', { exact: true })).toBeVisible()
  const badge = page.getByRole('listitem').filter({ hasText: '배지 민팅' })
  await expect(badge.getByText('완료')).toBeVisible()
  await expect(badge.getByRole('link', { name: '거래 보기' })).toBeVisible()
  await expect(badge.getByRole('button')).toHaveCount(0)

  const swap = page.getByRole('listitem').filter({ hasText: '모의 스왑' })
  await swap.getByRole('button', { name: '참여하기' }).click()
  // Scoped by its text: the Next dev indicator is a role=status element too.
  await expect(page.getByRole('status').filter({ hasText: '퀘스트를 완료했습니다.' })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('350', { exact: true })).toBeVisible()
  await expect(page.getByRole('listitem').filter({ hasText: '모의 스왑' }).getByText('완료')).toBeVisible()
  const swapped = await chain.readContract({
    address: contracts.mockDex,
    abi: parseAbi(['function swapCount(address) view returns (uint256)']),
    functionName: 'swapCount',
    args: [wallet],
  })
  expect(swapped).toBe(1n)

  // Disconnect on the web: the agent's token stops working.
  await page.getByRole('link', { name: '연결된 에이전트' }).click()
  await page.getByRole('checkbox', { name: /연결을 끊으면/ }).check()
  await page.getByRole('button', { name: '연결 끊기' }).click()
  await expect(page.getByText('연결된 에이전트가 없습니다.')).toBeVisible()
  const refused = await call('POST', '/api/v1/quests/mock-swap/participations', tokens.access_token)
  expect(refused.status).toBe(401)
  expect(refused.headers.get('www-authenticate')).toContain('invalid_token')
})
