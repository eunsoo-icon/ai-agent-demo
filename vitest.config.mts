import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url))

export default defineConfig({
  resolve: {
    alias: {
      '@': r('./src'),
      // Tests run outside the react-server condition; load the no-op entry of the marker package.
      'server-only': r('./node_modules/server-only/empty.js'),
    },
  },
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    exclude: ['test/live/**', 'test/e2e/**', 'node_modules/**', 'contracts/**'],
    environment: 'node',
  },
})
