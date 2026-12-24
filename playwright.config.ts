import { defineConfig, devices } from '@playwright/test'

import { E2E_ORIGIN } from './test/e2e/env'

// Level 2 (design §13.2): a real browser against `next dev` with fake sign-in, fake wallets and an
// in-memory database. `pnpm test:e2e`; not part of `pnpm test`.

export default defineConfig({
  testDir: 'test/e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  timeout: 90_000,
  // `next dev` compiles a route on its first visit, which took just over the default 5 s on GitHub's runners.
  expect: { timeout: 20_000 },
  reporter: 'list',
  use: { baseURL: E2E_ORIGIN, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'pnpm exec tsx --conditions=react-server test/e2e/server.ts',
    url: `${E2E_ORIGIN}/.well-known/poppy.json`,
    timeout: 180_000,
    reuseExistingServer: false,
    stdout: 'pipe',
    stderr: 'pipe',
  },
})
