import { describe, expect, it } from 'vitest'

import { BASE_SEPOLIA_CHAIN_ID, parseEnv } from '@/server/config/env'

const KEY_32 = Buffer.alloc(32, 7).toString('base64')

function errorOf(raw: Record<string, string | undefined>): string {
  try {
    parseEnv(raw)
  } catch (err) {
    return (err as Error).message
  }
  throw new Error('expected parseEnv to throw')
}

describe('parseEnv', () => {
  it('applies local defaults', () => {
    const env = parseEnv({})
    expect(env.PUBLIC_ORIGIN).toBe('http://localhost:3000')
    expect(env.CHAIN_ID).toBe(BASE_SEPOLIA_CHAIN_ID)
    expect(env.RPC_URL).toBe('https://sepolia.base.org')
    expect(env.LOG_LEVEL).toBe('info')
  })

  it('treats empty values as unset, like blank lines copied from .env.example', () => {
    const env = parseEnv({ DATABASE_URL: '', CRON_SECRET: '', IDENTITY_HMAC_KEYS: '', PUBLIC_ORIGIN: '', CHAIN_ID: '' })
    expect(env.DATABASE_URL).toBeUndefined()
    expect(env.CRON_SECRET).toBeUndefined()
    expect(env.IDENTITY_HMAC_KEYS).toBeUndefined()
    expect(env.PUBLIC_ORIGIN).toBe('http://localhost:3000')
    expect(env.CHAIN_ID).toBe(BASE_SEPOLIA_CHAIN_ID)
  })

  it('strips a trailing slash from PUBLIC_ORIGIN and rejects a path', () => {
    expect(parseEnv({ PUBLIC_ORIGIN: 'https://quest.example/' }).PUBLIC_ORIGIN).toBe('https://quest.example')
    expect(errorOf({ PUBLIC_ORIGIN: 'https://quest.example/app' })).toContain('PUBLIC_ORIGIN')
  })

  it('pins the chain to Base Sepolia (C-06)', () => {
    expect(errorOf({ CHAIN_ID: '8453' })).toContain('CHAIN_ID')
  })

  it('validates contract addresses', () => {
    expect(errorOf({ BADGE_CONTRACT_ADDRESS: '0x1234' })).toContain('BADGE_CONTRACT_ADDRESS')
  })

  describe('production guard (T-03-b)', () => {
    const prod = { NODE_ENV: 'production', PUBLIC_ORIGIN: 'https://quest.example' }

    it('accepts a clean production environment', () => {
      expect(parseEnv(prod).NODE_ENV).toBe('production')
    })

    it.each(['AUTH_PROVIDER', 'WALLET_PROVIDER', 'POPPY_TEST_CLIENT_OVERRIDES', 'ANVIL_RPC_URL'])(
      'refuses to boot with test-mode variable %s',
      (name) => {
        expect(errorOf({ ...prod, [name]: 'fake' })).toContain(`${name}: test-mode variable is not allowed`)
      },
    )

    it('treats VERCEL_ENV=production as production', () => {
      expect(errorOf({ VERCEL_ENV: 'production', PUBLIC_ORIGIN: 'https://quest.example', AUTH_PROVIDER: 'fake' })).toContain(
        'AUTH_PROVIDER',
      )
    })

    it('allows test-mode variables outside production', () => {
      expect(parseEnv({ NODE_ENV: 'test', AUTH_PROVIDER: 'fake' }).NODE_ENV).toBe('test')
    })

    it('requires https in production', () => {
      expect(errorOf({ NODE_ENV: 'production', PUBLIC_ORIGIN: 'http://quest.example' })).toContain('must use https')
    })
  })

  it.each(['DEPLOYER_PRIVATE_KEY', 'POLICY_ADMIN_PRIVATE_KEY', 'FAKE_AGENT_PRIVATE_JWK'])(
    'refuses operator-only key %s on Vercel',
    (name) => {
      expect(errorOf({ VERCEL_ENV: 'preview', [name]: 'x' })).toContain(`${name}: operator-only key`)
    },
  )

  it('never echoes values in the error message', () => {
    const secret = 'super-secret-value-123'
    const msg = errorOf({ VERCEL: '1', DEPLOYER_PRIVATE_KEY: secret, CRON_SECRET: secret })
    expect(msg).not.toContain(secret)
  })

  describe('IDENTITY_HMAC_KEYS (design §4.5)', () => {
    it('parses versioned keys', () => {
      const keys = parseEnv({ IDENTITY_HMAC_KEYS: `1:${KEY_32},2:${KEY_32}` }).IDENTITY_HMAC_KEYS
      expect([...keys!.keys()]).toEqual([1, 2])
      expect(keys!.get(2)!.length).toBe(32)
    })

    it('rejects short keys, duplicates and bad format', () => {
      expect(errorOf({ IDENTITY_HMAC_KEYS: `1:${Buffer.alloc(16).toString('base64')}` })).toContain('at least 32 bytes')
      expect(errorOf({ IDENTITY_HMAC_KEYS: `1:${KEY_32},1:${KEY_32}` })).toContain('listed twice')
      expect(errorOf({ IDENTITY_HMAC_KEYS: KEY_32 })).toContain('<version>:<base64 key>')
    })
  })
})
