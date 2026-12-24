import 'server-only'

import { LIMITS } from '../../../config/limits'

import { ApiError } from '@/server/http/errors'
import { DEVICE_TOKEN_PREFIX } from '@/server/oauth/tokens'
import { noteCaller } from '@/server/ops/caller'
import {
  assertNoUrlCredentials,
  clientIp,
  ipKey,
  verifyPoppyRequest,
  type AccessTokenInfo,
  type PoppyDeps,
  type VerifyRequestOptions,
} from '@/server/poppy/request'
import { enforce } from '@/server/ratelimit/limiter'
import { isDeviceSignInDisabled } from '@/server/settings/settings'

// Who is calling an agent endpoint, whichever way it signed in (design §17.3 V-04, §18.7.3).
//
// A device token is used without a Poppy Session. Everything else goes to the Poppy check
// unchanged, so a Poppy token still cannot be used without its Session.

export interface VerifiedCaller {
  channel: 'poppy' | 'token'
  clientId: string
  token?: AccessTokenInfo
}

const DEVICE_BEARER = new RegExp(`^bearer\\s+(${DEVICE_TOKEN_PREFIX}\\S+)$`, 'i')

export async function verifyAgentRequest(request: Request, deps: PoppyDeps, opts: { requireSession: true }): Promise<VerifiedCaller>
export async function verifyAgentRequest(request: Request, deps: PoppyDeps, opts: VerifyRequestOptions): Promise<VerifiedCaller | null>
export async function verifyAgentRequest(request: Request, deps: PoppyDeps, opts: VerifyRequestOptions): Promise<VerifiedCaller | null> {
  const device = DEVICE_BEARER.exec(request.headers.get('authorization') ?? '')
  if (device) return verifyDeviceRequest(request, deps, device[1])
  const v = await verifyPoppyRequest(request, deps, opts)
  return v && { channel: 'poppy', clientId: v.clientId, token: v.token }
}

async function verifyDeviceRequest(request: Request, deps: PoppyDeps, accessToken: string): Promise<VerifiedCaller> {
  const now = deps.now()
  await enforce(deps.db, LIMITS.unverifiedPerIp, ipKey(clientIp(request)), now)
  assertNoUrlCredentials(request)
  // Two identities in one request: there is no right answer to whose request it is.
  if (request.headers.has('poppy-session')) {
    throw new ApiError('invalid_request', 'a device token cannot be used with a Poppy-Session header')
  }
  if (await isDeviceSignInDisabled(deps.db)) {
    throw new ApiError('temporarily_unavailable', 'device sign-in is turned off for now', { retryAfterSec: 3600 })
  }
  const token = deps.tokens ? await deps.tokens.lookupDevice(accessToken, now) : null
  if (!token) throw new ApiError('invalid_token', 'the access token is expired, revoked, or invalid')
  await enforce(deps.db, LIMITS.devicePerConnection, token.grantId, now)
  // Shared with every other connection of the account, so more connections never mean more calls.
  await enforce(deps.db, LIMITS.accountApiPerAccount, token.accountId, now)
  noteCaller(request, token.clientId, token.accountId)
  return { channel: 'token', clientId: token.clientId, token }
}
