// Scopes offered to Personal Agents (FR-INT-05, design §3.4; spec §4.7).
// One source for poppy.json auth.scopes/scope_hints, both OAuth metadata documents, OpenAPI and the
// consent page. Agents read the English descriptions; the consent page uses the dictionaries.

export const SCOPES = ['quests:read', 'quests:execute', 'profile:read', 'profile:write', 'wallet:read'] as const
export type Scope = (typeof SCOPES)[number]

export interface ScopeHint {
  changes: 'none' | 'reversible' | 'irreversible'
  personal_data: boolean
}

export const SCOPE_DESCRIPTIONS: Record<Scope, string> = {
  'quests:read':
    'See your quest progress and the results of quests you joined, including transaction links. Needed to check whether a quest finished.',
  'quests:execute':
    'Join quests for you. The service sends a fixed testnet transaction from your agent-quest wallet for each quest, with gas paid by the service. Needed to join any on-chain quest. A sent transaction cannot be undone.',
  'profile:read':
    'See your wallet address, point balance, point history, and your referral code and prompt. Needed to report points or share a referral.',
  'profile:write':
    "Apply a friend's referral code to your new account. Only possible shortly after sign-up, once. Not needed for anything else.",
  'wallet:read':
    'See the balances of your agent-quest wallet on the supported networks. Needed to tell you what is in your wallet. Cannot move anything.',
}

export const SCOPE_HINTS: Record<Scope, ScopeHint> = {
  'quests:read': { changes: 'none', personal_data: false },
  'quests:execute': { changes: 'irreversible', personal_data: false },
  'profile:read': { changes: 'none', personal_data: true },
  'profile:write': { changes: 'irreversible', personal_data: false },
  'wallet:read': { changes: 'none', personal_data: true },
}

/**
 * What a device connection may hold (design §18.7.3), checked when it is issued and on every use, so
 * a scope added to SCOPES is not opened here by itself. `profile:write` is left out: it names the
 * referrer once, the one thing someone who tricked a User into approving could profit from.
 */
export const DEVICE_SCOPES: readonly Scope[] = ['quests:read', 'quests:execute', 'profile:read', 'wallet:read']

export function isScope(s: string): s is Scope {
  return (SCOPES as readonly string[]).includes(s)
}

/**
 * Parses an OAuth scope parameter (RFC 6749 §3.3): space-separated, no duplicates kept, every entry
 * one we offer. Returns null when it is missing, empty or names an unknown scope (spec §4.7).
 */
export function parseScopeParam(raw: string | null | undefined): Scope[] | null {
  if (raw == null) return null
  const parts = raw.split(' ').filter((p) => p.length > 0)
  if (parts.length === 0) return null
  const out: Scope[] = []
  for (const p of parts) {
    if (!isScope(p)) return null
    if (!out.includes(p)) out.push(p)
  }
  return sortScopes(out)
}

/** Stable order, the order of SCOPES. */
export function sortScopes(scopes: readonly Scope[]): Scope[] {
  return SCOPES.filter((s) => scopes.includes(s))
}
