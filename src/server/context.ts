import 'server-only'

import { getEnv } from '@/server/config/env'
import { companyIdFromOrigin } from '@/server/config/public'
import { getDb } from '@/server/db/client'
import { AgentKeyResolver } from '@/server/poppy/agentKeys'
import type { PoppyDeps } from '@/server/poppy/request'
import { safeFetchJson, withTestOverrides } from '@/server/poppy/safeFetch'
import { DelegationCache } from '@/server/poppy/session'

// Dependencies for route handlers in the running app. Tests build their own (PGlite, in-memory
// client metadata) and call the same handler functions.

export type AppDeps = PoppyDeps

let cached: AppDeps | undefined

export function appDeps(): AppDeps {
  if (cached) return cached
  const env = getEnv()
  const now = () => Math.floor(Date.now() / 1000)
  cached = {
    db: getDb(),
    publicOrigin: companyIdFromOrigin(env.PUBLIC_ORIGIN),
    companyId: companyIdFromOrigin(env.PUBLIC_ORIGIN),
    keys: new AgentKeyResolver(withTestOverrides(safeFetchJson, env.POPPY_TEST_CLIENT_OVERRIDES), now),
    delegationCache: new DelegationCache(),
    now,
  }
  return cached
}
