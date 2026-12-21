import { expect, test } from '@playwright/test'

import ko from '../../src/i18n/ko.json'

// Test sign-in before the page is interactive (a flaky full run signed in as the default "tester"):
// the JS chunks are held back, the name is typed into the server-rendered input, then hydration is
// let through. The button must wait for hydration (no native form submit) and the typed name must
// survive it (uncontrolled input). Fails if either half of the fix in SignIn/AuthProvider is undone.

test.use({ extraHTTPHeaders: { 'x-forwarded-for': '203.0.113.99' } })

test('a name typed before hydration is the one that signs in', async ({ page }) => {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  await page.route('**/_next/static/chunks/**', async (route) => {
    await gate
    await route.continue()
  })
  await page.goto('/ko/login', { waitUntil: 'commit' })
  await page.getByLabel(ko.auth.testUserName).fill('typed-early')
  release()
  await page.getByRole('button', { name: ko.auth.signInTest }).click()
  await page.getByRole('checkbox', { name: ko.delegation.agree }).check()
  await page.getByRole('button', { name: ko.signup.create, exact: true }).click()
  await expect(page).toHaveURL(/\/ko\/me/)
  await expect(page.getByRole('main').getByText('typed-early@example.test').first()).toBeVisible()
})
