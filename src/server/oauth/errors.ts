import 'server-only'

import { createLogger } from '@/server/log'

// OAuth endpoint errors (RFC 6749 §5.2, RFC 7009 §2.2.1, RFC 8707; spec §4.7). JSON body with
// `error` and an English `error_description`; never account data.

export const OAUTH_ERROR_STATUS = {
  invalid_request: 400,
  invalid_client: 401,
  invalid_grant: 400,
  unauthorized_client: 400,
  unsupported_grant_type: 400,
  invalid_scope: 400,
  invalid_target: 400,
  unsupported_token_type: 400,
  // RFC 8628 §3.5
  authorization_pending: 400,
  slow_down: 400,
  access_denied: 400,
  expired_token: 400,
  rate_limited: 429,
  temporarily_unavailable: 503,
} as const

export type OAuthErrorCode = keyof typeof OAUTH_ERROR_STATUS

export class OAuthError extends Error {
  constructor(
    readonly code: OAuthErrorCode,
    message: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message)
    this.name = 'OAuthError'
  }
}

export const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' }

export function oauthErrorResponse(err: OAuthError): Response {
  // RFC 6749 §5.2 has no rate limit code; spec §5.6 asks for 429 + Retry-After on any endpoint.
  const error = err.code === 'rate_limited' ? 'slow_down' : err.code
  return Response.json(
    { error, error_description: err.message },
    { status: OAUTH_ERROR_STATUS[err.code], headers: { ...NO_STORE, ...err.headers } },
  )
}

const log = createLogger('oauth')

export function withOAuthErrors<A extends unknown[]>(handler: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await handler(...args)
    } catch (err) {
      if (err instanceof OAuthError) {
        // Every refusal, so an agent that stops partway through sign-in can be diagnosed from logs.
        // A waiting agent polls every few seconds; that is not a refusal.
        if (err.code !== 'authorization_pending') log.info('request refused', { error: err.code, reason: err.message })
        return oauthErrorResponse(err)
      }
      log.error('unhandled error', { error: err })
      return Response.json({ error: 'server_error', error_description: 'Unexpected error.' }, { status: 500, headers: NO_STORE })
    }
  }
}
