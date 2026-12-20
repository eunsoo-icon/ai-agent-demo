import 'server-only'

import { getEnv } from './env'

export const SERVICE_NAME = 'agent-quest'

/** Public origin agents use to reach this service, e.g. https://quest.example (no trailing slash). */
export function publicOrigin(): string {
  return companyIdFromOrigin(getEnv().PUBLIC_ORIGIN)
}

/**
 * Poppy company identifier = OAuth issuer = public origin, lowercase host, no trailing slash
 * (design §3.1, K-02). The string must not change when sign-in is added.
 */
export function companyIdFromOrigin(origin: string): string {
  return new URL(origin).origin.toLowerCase()
}
