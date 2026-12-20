// Sybil and request limits, initial values (design §11.2). Operators change them here.
// Each limit is a fixed window: at most `limit` events per `windowSec` seconds per key.

export interface RateLimit {
  /** Policy name used in the RateLimit / RateLimit-Policy response fields. */
  name: string
  limit: number
  windowSec: number
}

const MINUTE = 60
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export const LIMITS = {
  /** Any request to an agent endpoint, before verification, per network address. */
  unverifiedPerIp: { name: 'ip', limit: 120, windowSec: MINUTE },
  /** Verified requests per agent (counted only after the Session JWT verifies). */
  verifiedPerClient: { name: 'agent', limit: 1_200, windowSec: MINUTE },
  /** Verified requests per agent user. */
  verifiedPerClientUser: { name: 'agent-user', limit: 120, windowSec: MINUTE },
  /** New Poppy Sessions per agent. */
  newSessionsPerClient: { name: 'agent-sessions', limit: 300, windowSec: MINUTE },
  // Later phases (P3+): account API calls, participation requests, sponsored executions,
  // authorization requests, token endpoint, new accounts, feedback.
  accountApiPerAccount: { name: 'account', limit: 120, windowSec: MINUTE },
  participationsPerAccount: { name: 'participations', limit: 10, windowSec: HOUR },
  sponsoredPerAccount: { name: 'sponsored', limit: 5, windowSec: DAY },
} as const satisfies Record<string, RateLimit>

export type LimitName = keyof typeof LIMITS
