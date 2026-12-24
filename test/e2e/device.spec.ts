import { expect, test, type Page } from '@playwright/test'

import en from '../../src/i18n/en.json'
import ko from '../../src/i18n/ko.json'

import { E2E_ORIGIN } from './env'

// Device sign-in at level 2 (FR-INT-14; design §18.7): an agent that knows no Poppy starts it, a new
// User signs up and comes back to approve, and the agent uses the token until the User ends it.

const API = `${E2E_ORIGIN}/api/v1`
const CLIENT = 'urn:agent-quest:device'
const post = (path: string, body: Record<string, string>) => fetch(`${API}/device/${path}`, { method: 'POST', body: new URLSearchParams(body) })
const poll = (code: string) => post('token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: CLIENT, device_code: code })
const start = async (name: string) =>
  (await (await post('code', { client_id: CLIENT, scope: 'quests:read profile:read wallet:read', agent_name: name })).json()) as {
    device_code: string
    user_code: string
    verification_uri: string
    verification_uri_complete: string
  }

async function signInAndUp(page: Page, d: typeof ko | typeof en, name: string) {
  await page.getByLabel(d.auth.testUserName).fill(name)
  await page.getByRole('button', { name: d.auth.signInTest }).click()
  await page.getByRole('checkbox', { name: d.delegation.agree }).check()
  await page.getByRole('button', { name: d.signup.create, exact: true }).click()
}

test('a new User signs up, comes back, approves for 30 days; the agent reads balances until disconnected', async ({ page }) => {
  test.setTimeout(150_000)
  await page.setExtraHTTPHeaders({ 'x-forwarded-for': '203.0.113.61' })
  const codes = await start('<b>Pickle</b>')
  // A link preview opens it first, signed out: nothing happens and nothing is told.
  const preview = await (await fetch(codes.verification_uri_complete)).text()
  expect(preview).not.toContain('Pickle')
  expect((await (await poll(codes.device_code)).json()).error).toBe('authorization_pending')

  const opened = await page.goto(codes.verification_uri_complete)
  await expect(page).toHaveURL(`${E2E_ORIGIN}/ko/device?user_code=${codes.user_code}`)
  expect(opened!.headers()).toMatchObject({ 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' })
  await expect(page.getByText('Pickle')).toHaveCount(0)
  await signInAndUp(page, ko, 'device-user')

  await expect(page.locator('[data-status="pending"]')).toBeVisible()
  await expect(page).toHaveURL(`${E2E_ORIGIN}/ko/device?user_code=${codes.user_code}`)
  await expect(page.getByText('"<b>Pickle</b>"')).toBeVisible()
  await expect(page.getByText(ko.device.unverified)).toBeVisible()
  await expect(page.getByText(ko.device.warning)).toBeVisible()
  await expect(page.locator('[data-user-code]')).toHaveText(codes.user_code)
  await expect(page.getByRole('radio', { name: ko.device.durations.hour })).toBeChecked()
  const approve = page.getByRole('button', { name: ko.device.approve, exact: true })
  const [a, b] = [await approve.boundingBox(), await page.getByRole('button', { name: ko.consent.decline, exact: true }).boundingBox()]
  expect(Math.abs(a!.height - b!.height)).toBeLessThanOrEqual(2)
  expect(Math.abs(a!.width - b!.width)).toBeLessThanOrEqual(2)

  // Without the confirmation the browser does not send the form.
  await approve.click()
  expect(await page.getByRole('checkbox', { name: ko.device.confirm }).evaluate((e: HTMLInputElement) => e.validity.valueMissing)).toBe(true)
  await page.getByRole('checkbox', { name: ko.device.confirm }).check()
  await page.getByRole('radio', { name: ko.device.durations.month }).check()
  await page.locator('[data-scope="profile:read"] input').uncheck()
  await approve.click()
  await expect(page.locator('[data-status="approved"]')).toBeVisible()
  await expect(page).toHaveURL(`${E2E_ORIGIN}/ko/device?result=approved-month`)
  await expect(page.getByText(ko.device.keepPrompt)).toBeVisible()

  await new Promise((r) => setTimeout(r, 5_000)) // the polling interval
  const token = await (await poll(codes.device_code)).json()
  expect(token).toMatchObject({ token_type: 'Bearer', expires_in: 30 * 86_400, scope: 'quests:read wallet:read' })
  const call = (path: string) => fetch(`${API}${path}`, { headers: { authorization: `Bearer ${token.access_token}` } })
  const balances = await call('/wallet/balances')
  expect(balances.status).toBe(200)
  expect((await balances.json()).balances.length).toBeGreaterThan(0)
  expect((await call('/me')).status).toBe(403)

  await page.goto(codes.verification_uri_complete)
  await expect(page.getByText(ko.device.processed)).toBeVisible()

  await page.goto('/ko/me/agents')
  const row = page.locator('[data-connection-id]')
  await expect(row).toHaveCount(1)
  await expect(row.getByRole('heading')).toHaveText('"<b>Pickle</b>"')
  await expect(page.locator('[data-copy="device-prompt"]')).toContainText('/api/v1/openapi.json')
  await row.getByRole('checkbox').check()
  await row.getByRole('button', { name: ko.agents.disconnect }).click()
  await expect(page.locator('[data-status="empty"]')).toBeVisible()
  expect((await call('/wallet/balances')).status).toBe(401)
})

test('typing the code by hand in English, a wrong one first, then declining', async ({ page, context }) => {
  await page.setExtraHTTPHeaders({ 'x-forwarded-for': '203.0.113.62' })
  await context.addCookies([{ name: 'aq_lang', value: 'en', url: E2E_ORIGIN }])
  const codes = await start('Helper')
  await page.goto(codes.verification_uri)
  await expect(page).toHaveURL(`${E2E_ORIGIN}/en/device`)
  const type = async (code: string) => {
    await page.getByLabel(en.device.enterCode).fill(code)
    await page.getByRole('button', { name: en.device.next, exact: true }).click()
  }
  await type('nope')
  await expect(page.getByText(en.device.notFound)).toBeVisible()
  await type(codes.user_code.toLowerCase().replace('-', ' '))
  await signInAndUp(page, en, 'device-decliner')
  await expect(page.locator('[data-status="pending"]')).toBeVisible()
  await page.getByRole('button', { name: en.consent.decline, exact: true }).click()
  await expect(page.getByText(en.device.denied)).toBeVisible()
  expect((await (await poll(codes.device_code)).json()).error).toBe('access_denied')
})
