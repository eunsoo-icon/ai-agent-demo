import { readFileSync } from 'node:fs'

import { expect, test } from '@playwright/test'

import ko from '../../src/i18n/ko.json'
import { FakeAgent } from '../fake-agent/agent'
import { runSignedIn, runSignedOut } from '../fake-agent/flow'

import { AGENT_KEYS_FILE, AGENT_OPTIONS, CALLBACK, E2E_ORIGIN } from './env'

// The level 3 flow (test/fake-agent/flow.ts, run by `pnpm fake-agent:live` against the public
// deployment) run here against the level 2 stack, so the code the operator runs by hand is tested.
// Only the sign-in differs: the browser is driven instead of a person signing in with Google.

test.use({ extraHTTPHeaders: { 'x-forwarded-for': '203.0.113.31' } })

let agent: FakeAgent
test.beforeAll(async () => {
  agent = await FakeAgent.restore(AGENT_OPTIONS, JSON.parse(readFileSync(AGENT_KEYS_FILE, 'utf8')))
})

test('level 3 flow: discovery, signed-out list, forged key refused, sign-in, a quest confirmed, revoke', async ({ page }) => {
  test.setTimeout(120_000)
  const lines: string[] = []
  const ctx = { origin: E2E_ORIGIN, agent, log: (m: string) => lines.push(m), userId: 'level3-runner-user' }

  const out = await runSignedOut(ctx)
  expect(out.companyId).toBe(E2E_ORIGIN)
  expect(out.quests.map((q) => q.id)).toContain('mint-badge')

  const result = await runSignedIn(ctx, {
    questId: 'mint-badge',
    redirectUri: CALLBACK,
    pollIntervalMs: 500,
    authorize: async (url) => {
      let resolveCallback!: (u: string) => void
      const callback = new Promise<string>((r) => (resolveCallback = r))
      await page.route(`${CALLBACK}**`, async (route) => {
        resolveCallback(route.request().url())
        await route.fulfill({ status: 200, contentType: 'text/plain', body: 'You can close this window.' })
      })
      await page.goto(url)
      await page.getByLabel(ko.auth.testUserName).fill('level3-runner')
      await page.getByRole('button', { name: ko.auth.signInTest }).click()
      await page.getByRole('checkbox', { name: ko.delegation.agree }).check()
      await page.getByRole('button', { name: ko.consent.approve, exact: true }).click()
      return callback
    },
  })
  expect(result.skipped).toBeUndefined()
  expect(result.participation).toMatchObject({ quest_id: 'mint-badge', status: 'confirmed', points_awarded: 100 })
  expect(result.pointsAfter).toBe(result.pointsBefore + 100)
  expect(lines.at(-1)).toContain('invalid_token')
})
