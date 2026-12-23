import 'server-only'

import { LIMITS } from '../../../config/limits'

import { findAccountByPrivyUser } from '@/server/accounts/service'
import { ApiError } from '@/server/http/errors'
import { createLogger } from '@/server/log'
import { clientIp, ipKey } from '@/server/poppy/request'
import { enforce } from '@/server/ratelimit/limiter'
import type { Db } from '@/server/db/client'

import type { IdentityProvider } from './identity'
import {
  createWebSession,
  deleteWebSession,
  webSessionCookieName,
  webSessionCookieOptions,
  WEB_SESSION_TTL_SEC,
} from './webSession'

// POST /api/web/session: Privy identity token → web session cookie. DELETE: sign out (design §4.2).

const log = createLogger('auth')

export interface WebSessionDeps {
  db: Db
  publicOrigin: string
  identity: IdentityProvider
  now: () => number
}

function setCookie(name: string, value: string, publicOrigin: string, maxAge: number): string {
  const o = webSessionCookieOptions(publicOrigin)
  return [`${name}=${value}`, 'Path=/', `Max-Age=${maxAge}`, 'HttpOnly', 'SameSite=Lax', ...(o.secure ? ['Secure'] : [])].join('; ')
}

/** Login CSRF: only our own pages may create or end a session. */
function assertSameOrigin(request: Request, publicOrigin: string) {
  if (request.headers.get('origin') !== publicOrigin) throw new ApiError('invalid_request', 'cross-origin request refused')
}

export async function handleCreateWebSession(request: Request, deps: WebSessionDeps): Promise<Response> {
  assertSameOrigin(request, deps.publicOrigin)
  await enforce(deps.db, LIMITS.unverifiedPerIp, ipKey(clientIp(request)), deps.now())
  let token: unknown
  try {
    token = ((await request.json()) as { token?: unknown }).token
  } catch {
    throw new ApiError('invalid_request', 'body must be JSON with a token')
  }
  if (typeof token !== 'string' || token.length === 0 || token.length > 8192) throw new ApiError('invalid_request', 'token is required')
  const identity = await deps.identity.verifyLoginToken(token)
  const account = await findAccountByPrivyUser(deps.db, identity.privyUserId)
  const sessionToken = await createWebSession(
    deps.db,
    { realm: deps.identity.realm, privyUserId: identity.privyUserId, accountId: account?.id ?? null },
    new Date(deps.now() * 1000),
  )
  log.info('web session started', { hasAccount: Boolean(account) })
  return Response.json(
    { has_account: Boolean(account) },
    {
      headers: {
        'Cache-Control': 'no-store',
        'Set-Cookie': setCookie(webSessionCookieName(deps.publicOrigin), sessionToken, deps.publicOrigin, WEB_SESSION_TTL_SEC),
      },
    },
  )
}

export async function handleDeleteWebSession(request: Request, deps: WebSessionDeps): Promise<Response> {
  assertSameOrigin(request, deps.publicOrigin)
  const name = webSessionCookieName(deps.publicOrigin)
  const cookie = (request.headers.get('cookie') ?? '')
    .split(';')
    .map((p) => p.trim().split('='))
    .find(([k]) => k === name)?.[1]
  await deleteWebSession(deps.db, deps.identity.realm, cookie)
  return new Response(null, {
    status: 204,
    headers: { 'Cache-Control': 'no-store', 'Set-Cookie': setCookie(name, '', deps.publicOrigin, 0) },
  })
}
