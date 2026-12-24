import 'server-only'

import { ApiError } from '@/server/http/errors'
import type { Scope } from '@/server/oauth/scopes'
import type { VerifiedCaller } from '@/server/agents/request'
import type { AccessTokenInfo } from '@/server/poppy/request'

// Scope enforcement shared by every account endpoint (FR-INT-05, design §3.4; spec §5.4, §7).

/**
 * The verified access token, when it has `scope`. No token: 401 with a challenge naming the scope.
 * Token without the scope: 403 insufficient_scope.
 */
export function requireScope(v: VerifiedCaller | null, scope: Scope): AccessTokenInfo {
  if (!v?.token) throw new ApiError('token_required', 'this request needs a signed-in account', { scope })
  if (!v.token.scopes.includes(scope)) throw new ApiError('insufficient_scope', `the access token lacks ${scope}`, { scope })
  return v.token
}

/** The token's account when it carries `scope`, else undefined (optional per-caller fields). */
export function accountWithScope(v: VerifiedCaller | null, scope: Scope): string | undefined {
  return v?.token?.scopes.includes(scope) ? v.token.accountId : undefined
}
