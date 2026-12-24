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
  /** Authorization requests created, per network address. */
  authorizePerIp: { name: 'authorize', limit: 30, windowSec: HOUR },
  /** Token and revocation endpoint calls per agent (after client authentication). */
  tokenPerClient: { name: 'token', limit: 60, windowSec: MINUTE },
  /** New accounts per network address, per agent, and in total. */
  newAccountsPerIp: { name: 'signup-ip', limit: 3, windowSec: DAY },
  newAccountsPerClient: { name: 'signup-agent', limit: 200, windowSec: DAY },
  newAccountsTotal: { name: 'signup', limit: 500, windowSec: DAY },
  /** Agent API calls per account (signed-in requests). */
  accountApiPerAccount: { name: 'account', limit: 120, windowSec: MINUTE },
  participationsPerAccount: { name: 'participations', limit: 10, windowSec: HOUR },
  /** Balance reads that call Privy or the RPC, per account. Cached answers are not counted (design §18.4). */
  balancesPerAccount: { name: 'balances', limit: 30, windowSec: MINUTE },
  /** Device sign-in (design §18.7.7). Agents share server addresses, so the per-address limits are loose. */
  deviceStartPerIp: { name: 'device-start', limit: 60, windowSec: HOUR },
  devicePollPerIp: { name: 'device-poll', limit: 600, windowSec: MINUTE },
  /** Wrong user codes on the approval page. Right ones are not counted. */
  deviceCodeMissPerIp: { name: 'device-code-ip', limit: 10, windowSec: HOUR },
  deviceCodeMissPerAccount: { name: 'device-code-account', limit: 10, windowSec: HOUR },
  devicePerConnection: { name: 'connection', limit: 60, windowSec: MINUTE },
  sponsoredPerAccount: { name: 'sponsored', limit: 5, windowSec: DAY },
} as const satisfies Record<string, RateLimit>

export type LimitName = keyof typeof LIMITS
