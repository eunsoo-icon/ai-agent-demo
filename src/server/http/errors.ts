import 'server-only'

import { createLogger } from '@/server/log'

// Error model for every agent-facing endpoint (design §3.6, §10.1.3).
// Bodies are `{ error, error_description }`; descriptions are English, for developers, and never
// carry account data or another user's data (guide: Error messages).

export const ERROR_STATUS = {
  // Poppy (spec §5.3, §3.4, §7)
  invalid_session: 400,
  session_ended: 400,
  version_unsupported: 400,
  invalid_request: 400,
  // OAuth resource errors (spec §7, RFC 6750 §3.1)
  token_required: 401,
  invalid_token: 401,
  insufficient_scope: 403,
  // App errors (design §10.1.3)
  quest_not_found: 404,
  participation_not_found: 404,
  referral_code_not_found: 404,
  quest_not_active: 409,
  quest_cap_reached: 409,
  gas_budget_exhausted: 409,
  wallet_not_ready: 409,
  attempts_exhausted: 409,
  referral_not_allowed: 409,
  rate_limited: 429,
  temporarily_unavailable: 503,
} as const

export type ErrorCode = keyof typeof ERROR_STATUS

export interface ApiErrorOptions {
  /** Seconds until a retry may succeed (429, 503). Sent as an integer, at least 1. */
  retryAfterSec?: number
  /** Scopes the request needed (401 token_required, 403 insufficient_scope). */
  scope?: string
  /** Extra response headers, e.g. RateLimit fields. */
  headers?: Record<string, string>
}

export class ApiError extends Error {
  readonly status: number

  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly options: ApiErrorOptions = {},
  ) {
    super(message)
    this.name = 'ApiError'
    this.status = ERROR_STATUS[code]
  }
}

export interface ErrorResponseContext {
  /** RFC 9728 metadata URL for WWW-Authenticate challenges (spec §7). */
  resourceMetadataUrl?: string
}

function quote(v: string): string {
  return `"${v.replace(/["\\]/g, '')}"`
}

/** Builds the HTTP response for an ApiError. */
export function errorResponse(err: ApiError, ctx: ErrorResponseContext = {}): Response {
  const headers = new Headers({ 'Cache-Control': 'no-store', ...err.options.headers })
  const { retryAfterSec, scope } = err.options
  if (retryAfterSec !== undefined) headers.set('Retry-After', String(Math.max(1, Math.ceil(retryAfterSec))))

  // Token errors go in WWW-Authenticate (spec §7, RFC 6750 §3).
  if (err.code === 'token_required' || err.code === 'invalid_token' || err.code === 'insufficient_scope') {
    const params: string[] = []
    if (err.code !== 'token_required') params.push(`error=${quote(err.code)}`)
    if (scope) params.push(`scope=${quote(scope)}`)
    if (ctx.resourceMetadataUrl) params.push(`resource_metadata=${quote(ctx.resourceMetadataUrl)}`)
    headers.set('WWW-Authenticate', params.length ? `Bearer ${params.join(', ')}` : 'Bearer')
    // A missing token is answered with the challenge alone.
    if (err.code === 'token_required') return new Response(null, { status: 401, headers })
  }

  return Response.json({ error: err.code, error_description: err.message }, { status: err.status, headers })
}

const log = createLogger('http')

/**
 * Wraps a route handler so thrown ApiErrors become their responses and anything else becomes an
 * opaque 500 (logged with the error, never echoed to the caller).
 */
export function withErrors<A extends unknown[]>(
  handler: (...args: A) => Promise<Response>,
  ctx: ErrorResponseContext | (() => ErrorResponseContext) = {},
): (...args: A) => Promise<Response> {
  return async (...args: A) => {
    try {
      return await handler(...args)
    } catch (err) {
      if (err instanceof ApiError) return errorResponse(err, typeof ctx === 'function' ? ctx() : ctx)
      log.error('unhandled error', { error: err })
      return Response.json(
        { error: 'server_error', error_description: 'Unexpected error.' },
        { status: 500, headers: { 'Cache-Control': 'no-store' } },
      )
    }
  }
}
