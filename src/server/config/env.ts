import 'server-only'

import { z } from 'zod'

// Environment contract. Source of truth: docs/design.md §12.4.
// Variables for later phases (P3+) are optional here; the module that needs one must check it.

export const BASE_SEPOLIA_CHAIN_ID = 84532

/** Variables that switch in fakes. Never allowed in production (design §11.5, T-03-b). */
export const TEST_MODE_VARS = [
  'AUTH_PROVIDER',
  'WALLET_PROVIDER',
  'POPPY_TEST_CLIENT_OVERRIDES',
  'ANVIL_RPC_URL',
] as const

/** Keys that stay on the operator's machine. Never allowed on Vercel (design §12.4). */
export const LOCAL_ONLY_VARS = [
  'DEPLOYER_PRIVATE_KEY',
  'POLICY_ADMIN_PRIVATE_KEY',
  'FAKE_AGENT_PRIVATE_JWK',
] as const

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, 'must be a 20-byte hex address')
const nonEmpty = z.string().trim().min(1)

const origin = z
  .string()
  .url()
  .transform((v) => v.replace(/\/$/, ''))
  .refine((v) => {
    const u = new URL(v)
    return u.pathname === '/' || u.pathname === ''
  }, 'must be an origin without a path')

const hmacKeys = z
  .string()
  .transform((raw, ctx) => {
    const keys = new Map<number, Buffer>()
    for (const part of raw.split(',').map((p) => p.trim()).filter(Boolean)) {
      const m = /^(\d+):([A-Za-z0-9+/=_-]+)$/.exec(part)
      if (!m) {
        ctx.addIssue({ code: 'custom', message: 'entries must look like <version>:<base64 key>' })
        return z.NEVER
      }
      const version = Number(m[1])
      const key = Buffer.from(m[2], 'base64')
      if (key.length < 32) {
        ctx.addIssue({ code: 'custom', message: `key version ${version} must be at least 32 bytes` })
        return z.NEVER
      }
      if (keys.has(version)) {
        ctx.addIssue({ code: 'custom', message: `key version ${version} is listed twice` })
        return z.NEVER
      }
      keys.set(version, key)
    }
    if (keys.size === 0) {
      ctx.addIssue({ code: 'custom', message: 'at least one key is required' })
      return z.NEVER
    }
    return keys
  })

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  VERCEL_ENV: z.enum(['development', 'preview', 'production']).optional(),
  PUBLIC_ORIGIN: origin.default('http://localhost:3000'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

  DATABASE_URL: nonEmpty.optional(),
  DATABASE_URL_UNPOOLED: nonEmpty.optional(),

  NEXT_PUBLIC_PRIVY_APP_ID: nonEmpty.optional(),
  PRIVY_APP_ID: nonEmpty.optional(),
  PRIVY_APP_SECRET: nonEmpty.optional(),
  PRIVY_SIGNER_ID: nonEmpty.optional(),
  PRIVY_AUTHORIZATION_PRIVATE_KEY: nonEmpty.optional(),
  PRIVY_POLICY_ID: nonEmpty.optional(),
  PRIVY_WEBHOOK_SECRET: nonEmpty.optional(),

  CHAIN_ID: z.coerce
    .number()
    .refine((v) => v === BASE_SEPOLIA_CHAIN_ID, `must be ${BASE_SEPOLIA_CHAIN_ID} (Base Sepolia, C-06)`)
    .default(BASE_SEPOLIA_CHAIN_ID),
  RPC_URL: z.string().url().default('https://sepolia.base.org'),
  RPC_URL_FALLBACK: z.string().url().optional(),
  BADGE_CONTRACT_ADDRESS: address.optional(),
  MOCK_DEX_CONTRACT_ADDRESS: address.optional(),
  ENTRYPOINT_ADDRESS: address.optional(),
  GAS_ESTIMATE_WEI: z.coerce.bigint().nonnegative().optional(),

  CRON_SECRET: z.string().min(32).optional(),
  PRIVY_SIGNER_ROTATION_PUBLIC_KEY: nonEmpty.optional(),
  // Test mode only (refused in production above): local Anvil chain for level-2 runs (design §13.1).
  ANVIL_RPC_URL: z.string().url().optional(),
  // Test mode only (refused in production above): fake sign-in and fake wallet (design §13.1).
  AUTH_PROVIDER: z.enum(['privy', 'fake']).default('privy'),
  WALLET_PROVIDER: z.enum(['privy', 'fake']).default('privy'),
  // Test mode only (refused in production above): JSON object mapping client metadata / jwks URLs
  // to local fixture files (design §13.2 level 2).
  POPPY_TEST_CLIENT_OVERRIDES: z
    .string()
    .refine((v) => {
      try {
        const o = JSON.parse(v) as unknown
        return !!o && typeof o === 'object' && !Array.isArray(o) && Object.values(o).every((x) => typeof x === 'string')
      } catch {
        return false
      }
    }, 'must be a JSON object of URL -> file path')
    .optional(),
  IDENTITY_HMAC_KEYS: hmacKeys.optional(),
  // Set per deployment by the release workflow (`vercel deploy --env`), shown at GET /api/version.
  // Loose on purpose: any `v*` tag the workflow accepts must not stop the app from booting.
  APP_VERSION: z.string().max(64).optional(),
  APP_COMMIT_SHA: z.string().regex(/^[0-9a-f]{40}$/, 'must be a full git commit SHA').optional(),
  APP_DEPLOYED_AT: z.string().datetime().optional(),
})

export type Env = z.infer<typeof schema>

type RawEnv = Record<string, string | undefined>

/**
 * Validates a raw environment. Throws one error listing every problem, so a bad deploy fails at
 * boot instead of on the first request that touches the variable.
 */
export function parseEnv(input: RawEnv): Env {
  // An empty value (`KEY=` copied from .env.example) means "not set", so later-phase variables
  // left blank in .env.local fall back to their optional/default handling.
  const raw: RawEnv = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined && v !== ''))
  const present = (k: string) => raw[k] !== undefined
  const problems: string[] = []

  const isProduction = raw.NODE_ENV === 'production' || raw.VERCEL_ENV === 'production'
  if (isProduction) {
    for (const k of TEST_MODE_VARS) if (present(k)) problems.push(`${k}: test-mode variable is not allowed in production`)
  }
  if (present('VERCEL_ENV') || present('VERCEL')) {
    for (const k of LOCAL_ONLY_VARS) if (present(k)) problems.push(`${k}: operator-only key must not be set on Vercel`)
  }

  const result = schema.safeParse(raw)
  if (!result.success) {
    for (const issue of result.error.issues) problems.push(`${issue.path.join('.')}: ${issue.message}`)
  }
  if (result.success && isProduction && !result.data.PUBLIC_ORIGIN.startsWith('https://')) {
    problems.push('PUBLIC_ORIGIN: must use https in production')
  }

  if (problems.length > 0) {
    // Messages name variables only, never values, so secrets cannot leak through this error.
    throw new Error(`Invalid environment:\n- ${problems.join('\n- ')}`)
  }
  return result.data!
}

let cached: Env | undefined

export function getEnv(): Env {
  cached ??= parseEnv(process.env)
  return cached
}
