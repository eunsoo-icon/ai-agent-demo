import { describe, expect, it } from 'vitest'

import { parseEnv } from '@/server/config/env'
import { handleVersion, versionInfo, versionLabel } from '@/server/ops/version'

const SHA = 'c388ec0a1b2c3d4e5f60718293a4b5c6d7e8f901'

describe('GET /api/version', () => {
  it('reports the release the workflow passed to the deployment', async () => {
    const env = parseEnv({ APP_VERSION: 'v0.1.2', APP_COMMIT_SHA: SHA, APP_DEPLOYED_AT: '2026-12-22T06:30:00Z', VERCEL_ENV: 'production', NODE_ENV: 'production', PUBLIC_ORIGIN: 'https://agent-quest-mu.vercel.app' })
    const res = handleVersion(env)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ version: 'v0.1.2', commit: SHA, deployedAt: '2026-12-22T06:30:00Z', environment: 'production' })
  })

  it('says dev for a build made outside the release workflow', () => {
    expect(versionInfo(parseEnv({}))).toEqual({ version: 'dev', commit: null, deployedAt: null, environment: 'development' })
  })

  it('accepts any v* tag so an odd tag never stops the app from booting', () => {
    expect(parseEnv({ APP_VERSION: 'v1' }).APP_VERSION).toBe('v1')
    expect(parseEnv({ APP_VERSION: 'v0.2.0-rc.1' }).APP_VERSION).toBe('v0.2.0-rc.1')
  })

  it('rejects a value that is not a full commit SHA or an ISO time', () => {
    expect(() => parseEnv({ APP_COMMIT_SHA: 'c388ec0' })).toThrow('APP_COMMIT_SHA')
    expect(() => parseEnv({ APP_DEPLOYED_AT: 'yesterday' })).toThrow('APP_DEPLOYED_AT')
  })

  it('the footer shows the tag and the short commit, or just "dev"', () => {
    expect(versionLabel({ version: 'v0.1.2', commit: SHA })).toBe('v0.1.2 (c388ec0)')
    expect(versionLabel({ version: 'dev', commit: null })).toBe('dev')
  })
})
