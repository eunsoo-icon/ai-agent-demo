import { expect, test, type BrowserContext, type Page } from '@playwright/test'

import en from '../../src/i18n/en.json'
import ko from '../../src/i18n/ko.json'

import { E2E_ORIGIN } from './env'

// A browser-driving agent (FR-INT-08, design §8.5, §13.4) finishes the web path with getByRole and
// getByText only: a referral link, web sign-up, joining on the quest page, the result, points,
// history, the referrer's reward and the leaderboard; then settings and withdrawal with the
// confirmation word, and a rejoin without the sign-up reward (T-04-d).

const fill = (t: string, name: string) => t.replace('{name}', name)

// Each person browses from their own address, as in real use: sign-ups are limited per IP (3 a day,
// config/limits.ts) and the other specs sign up from the default one.
let ip = 0
const nextIp = () => `198.51.100.${++ip}`
test.beforeEach(async ({ context }) => {
  await context.setExtraHTTPHeaders({ 'x-forwarded-for': nextIp() })
})

async function webSignUp(page: Page, lang: 'ko' | 'en', name: string) {
  const d = lang === 'ko' ? ko : en
  await page.goto(`/${lang}/login`)
  await page.getByLabel(d.auth.testUserName).fill(name)
  await page.getByRole('button', { name: d.auth.signInTest }).click()
  await page.getByRole('checkbox', { name: d.delegation.agree }).check()
  await page.getByRole('button', { name: d.signup.create, exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/${lang}/me`))
}

async function freshContext(context: BrowserContext, lang: 'ko' | 'en') {
  const browser = context.browser()!
  const c = await browser.newContext({ baseURL: E2E_ORIGIN, extraHTTPHeaders: { 'x-forwarded-for': nextIp() } })
  await c.addCookies([{ name: 'aq_lang', value: lang, url: E2E_ORIGIN }])
  return c
}

test('browser agent: referral link, web sign-up, join on the quest page, points, referrer reward, leaderboard', async ({ page, context }) => {
  test.setTimeout(150_000)
  // The referrer signs up on the web and copies the referral link.
  await webSignUp(page, 'en', 'web-referrer')
  await expect(page.getByRole('heading', { name: en.referral.title })).toBeVisible()
  const link = (await page.getByText(/\/r\/[0-9A-HJKMNP-TV-Z]{8}$/).textContent())!.trim()
  const code = link.slice(-8)
  expect(link).toBe(`${E2E_ORIGIN}/r/${code}`)
  await expect(page.getByText(fill(fill(en.referral.counts, '0'), '0').replace('{rewarded}', '0'))).toBeVisible()

  // The friend's browser agent opens the link (English via the language cookie) and signs up.
  const friendContext = await freshContext(context, 'en')
  const friend = await friendContext.newPage()
  await friend.goto(link)
  await expect(friend).toHaveURL(new RegExp(`/en\\?ref=${code}$`))
  await expect(friend.getByText(fill(en.home.referralSaved, code))).toBeVisible()
  await expect(friend.getByText(/Sign me up for agent-quest/)).toBeVisible()
  await friend.getByRole('link', { name: en.home.webStartLink }).click()
  await expect(friend).toHaveURL(/\/en\/login/)
  await friend.getByLabel(en.auth.testUserName).fill('web-friend')
  await friend.getByRole('button', { name: en.auth.signInTest }).click()
  await friend.getByRole('checkbox', { name: en.delegation.agree }).check()
  await friend.getByRole('button', { name: en.signup.create, exact: true }).click()
  await expect(friend).toHaveURL(/\/en\/me/)
  await expect(friend.getByText(en.referral.referred)).toBeVisible()

  // From the home page to the quest page, and join there.
  await friend.goto('/en')
  await friend.getByRole('link', { name: 'Mint the badge' }).click()
  await expect(friend.getByRole('heading', { name: 'Mint the badge' })).toBeVisible()
  await expect(friend.getByText(en.quests.status.not_joined)).toBeVisible()
  await friend.getByRole('button', { name: en.quests.join }).click()
  await expect(friend.getByRole('status').filter({ hasText: en.quests.result.confirmed })).toBeVisible({ timeout: 30_000 })
  await expect(friend.getByText('200', { exact: true })).toBeVisible()
  await expect(friend.getByRole('row').filter({ hasText: `${en.history.reasons.quest_reward} · Mint the badge` })).toBeVisible()

  // The quest page now shows it done, with the transaction link and no button.
  await friend.goto('/en/quests/mint-badge')
  await expect(friend.getByText(en.quests.status.confirmed, { exact: true })).toBeVisible()
  await expect(friend.getByRole('link', { name: en.quests.tx })).toBeVisible()
  await expect(friend.getByRole('button', { name: en.quests.join })).toHaveCount(0)

  // The referrer got the referral reward once.
  await page.reload()
  await expect(page.getByText('150', { exact: true })).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: en.history.reasons.referral_reward })).toHaveCount(1)
  await expect(page.getByText(fill(en.referral.counts, '1').replace('{rewarded}', '1'))).toBeVisible()
  // ...and the referral quest card says done, not "not joined" (it has no participation row).
  await expect(page.getByRole('listitem').filter({ hasText: 'Invite a friend' }).getByText(en.quests.status.confirmed, { exact: true })).toBeVisible()

  // Both are on the leaderboard, by handle only.
  await friend.getByRole('link', { name: en.nav.leaderboard }).click()
  await expect(friend.getByRole('heading', { name: en.leaderboard.title })).toBeVisible()
  await expect(friend.getByText(new RegExp(`^${en.leaderboard.me}: .+ · #\\d+ · 200$`))).toBeVisible()
  await expect(friend.getByText('web-friend')).toHaveCount(0)
  await friendContext.close()
})

test('settings: withdrawal needs the confirmation word, then rejoining gives no sign-up points', async ({ page }) => {
  test.setTimeout(120_000)
  await webSignUp(page, 'ko', 'web-leaver')
  await expect(page.getByText('100', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: ko.me.settings }).click()
  await expect(page.getByRole('heading', { name: ko.settings.title, level: 1 })).toBeVisible()
  await expect(page.getByText(ko.settings.exportUnavailable)).toBeVisible()

  const confirm = page.getByLabel(fill(ko.settings.confirmLabel, ko.settings.confirmWord))
  await confirm.fill('탈퇴할래')
  await page.getByRole('button', { name: ko.settings.withdrawButton }).click()
  await expect(page.getByText(ko.settings.errors.confirmMismatch)).toBeVisible()
  await expect(page).toHaveURL(/\/ko\/me\/settings/)

  await confirm.fill(ko.settings.confirmWord)
  await page.getByRole('button', { name: ko.settings.withdrawButton }).click()
  await expect(page).toHaveURL(/\/ko\?withdrawn=1$/, { timeout: 30_000 })
  await expect(page.getByText(ko.home.withdrawn)).toBeVisible()
  // Signed out: the account pages send the visitor to sign in.
  await page.goto('/ko/me')
  await expect(page).toHaveURL(/\/ko\/login/)

  // Same Google account again: a new account without the sign-up reward.
  await page.getByLabel(ko.auth.testUserName).fill('web-leaver')
  await page.getByRole('button', { name: ko.auth.signInTest }).click()
  await page.getByRole('checkbox', { name: ko.delegation.agree }).check()
  await page.getByRole('button', { name: ko.signup.create, exact: true }).click()
  await expect(page).toHaveURL(/\/ko\/me/)
  await expect(page.getByText(ko.history.empty)).toBeVisible()
  // Next to its label: zero balances are on the page too.
  await expect(page.getByText(ko.me.points, { exact: true }).locator('+ dd')).toHaveText('0')
})
