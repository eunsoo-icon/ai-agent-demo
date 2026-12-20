import 'server-only'

import { lt } from 'drizzle-orm'

import { LIMITS } from '../../../config/limits'

import { randomToken } from '@/server/crypto'
import { oauthAuthorizationRequests } from '@/server/db/schema'
import { ApiError } from '@/server/http/errors'
import { DEFAULT_LOCALE, isLocale, LANG_COOKIE, type Locale } from '@/i18n/locales'
import { createLogger } from '@/server/log'
import { clientIp, ipKey, type PoppyDeps } from '@/server/poppy/request'
import { rememberClient } from '@/server/poppy/stores'
import { enforce } from '@/server/ratelimit/limiter'

import { loadClient, matchRedirectUri, ClientLoadError } from './client'
import { parseScopeParam } from './scopes'

// GET /oauth/authorize: Direct Sign-In (spec §4.2, design §3.3.2).

export const AUTHORIZATION_REQUEST_TTL_SEC = 10 * 60
const CODE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/
const REFERRAL_CODE = /^[0-9A-HJKMNP-TV-Z]{8}$/
const MAX_STATE_LENGTH = 512
const SINGLE_PARAMS = [
  'response_type',
  'client_id',
  'redirect_uri',
  'scope',
  'state',
  'code_challenge',
  'code_challenge_method',
  'prompt',
  'resource',
  'referral_code',
] as const

const log = createLogger('oauth')

function cookie(request: Request, name: string): string | undefined {
  const header = request.headers.get('cookie') ?? ''
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === name) return decodeURIComponent(v.join('='))
  }
  return undefined
}

export function requestLocale(request: Request): Locale {
  const c = cookie(request, LANG_COOKIE)
  return isLocale(c) ? c : DEFAULT_LOCALE
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

const ERROR_PAGE_TEXT = {
  ko: {
    title: '연결 요청을 처리할 수 없습니다',
    body: '에이전트가 보낸 연결 요청이 올바르지 않습니다. 에이전트로 돌아가 다시 시도해 주세요.',
    detail: '개발자용 정보',
  },
  en: {
    title: 'This sign-in request cannot be used',
    body: 'The request your agent sent is not valid. Go back to your agent and try again.',
    detail: 'For developers',
  },
}

/**
 * Error shown in the browser without redirecting, for an unverifiable client or redirect_uri
 * (RFC 6749 §4.1.2.1): sending the User to an unchecked URL would make us an open redirector.
 */
export function authorizeErrorPage(lang: Locale, detail: string, status = 400): Response {
  const t = ERROR_PAGE_TEXT[lang]
  const html = `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(t.title)}</title></head><body style="font-family:system-ui,sans-serif;max-width:40rem;margin:4rem auto;padding:0 1rem"><h1>${escapeHtml(t.title)}</h1><p>${escapeHtml(t.body)}</p><p><small>${escapeHtml(t.detail)}: <code data-error="authorize">${escapeHtml(detail)}</code></small></p></body></html>`
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    },
  })
}

/** Redirect back to the agent with `iss` always present (RFC 9207, spec §4.2). */
export function redirectToClient(redirectUri: string, params: Record<string, string | null | undefined>, issuer: string): Response {
  const url = new URL(redirectUri)
  for (const [k, v] of Object.entries(params)) if (v != null) url.searchParams.set(k, v)
  url.searchParams.set('iss', issuer)
  return new Response(null, { status: 302, headers: { Location: url.toString(), 'Cache-Control': 'no-store' } })
}

export async function handleAuthorize(request: Request, deps: PoppyDeps): Promise<Response> {
  const lang = requestLocale(request)
  const now = deps.now()
  const q = new URL(request.url).searchParams

  try {
    await enforce(deps.db, LIMITS.authorizePerIp, ipKey(clientIp(request)), now)
  } catch (err) {
    if (err instanceof ApiError) return authorizeErrorPage(lang, 'too many sign-in requests; try again later', 429)
    throw err
  }

  // Steps that must not redirect: who the client is and where it wants the User sent.
  if (q.getAll('client_id').length > 1 || q.getAll('redirect_uri').length > 1) {
    return authorizeErrorPage(lang, 'client_id and redirect_uri must appear once')
  }
  const clientId = q.get('client_id')
  let client
  try {
    client = await loadClient(deps.keys, clientId)
  } catch (err) {
    if (err instanceof ClientLoadError) return authorizeErrorPage(lang, `client could not be verified: ${err.message}`)
    throw err
  }
  const rows = await deps.db.query.poppyClients.findFirst({ where: (c, { eq }) => eq(c.clientId, client.clientId) })
  if (rows?.blocked) return authorizeErrorPage(lang, 'this agent is not accepted', 403)
  const redirectUri = q.get('redirect_uri')
  if (!redirectUri || !matchRedirectUri(client.clientId, client.redirectUris, redirectUri)) {
    return authorizeErrorPage(lang, 'redirect_uri is not registered in the client metadata')
  }

  const state = q.get('state')
  const back = (error: string, description: string) =>
    redirectToClient(redirectUri, { error, error_description: description, state }, deps.companyId)

  for (const p of SINGLE_PARAMS) if (q.getAll(p).length > 1) return back('invalid_request', `${p} must appear once`)
  if (q.has('request_uri') || q.has('request')) return back('invalid_request', 'pushed and JWT-secured requests are not supported')
  if (q.get('response_type') !== 'code') return back('unsupported_response_type', 'response_type must be code')
  if (q.get('code_challenge_method') !== 'S256') return back('invalid_request', 'code_challenge_method must be S256')
  const codeChallenge = q.get('code_challenge')
  if (!codeChallenge || !CODE_CHALLENGE.test(codeChallenge)) return back('invalid_request', 'code_challenge must be an S256 challenge')
  if (state !== null && state.length > MAX_STATE_LENGTH) return back('invalid_request', 'state is too long')
  const scopes = parseScopeParam(q.get('scope'))
  if (!scopes) return back('invalid_scope', 'scope is missing or names a scope this service does not offer')
  const resource = q.get('resource')
  if (resource !== null && resource !== deps.publicOrigin) return back('invalid_target', 'unknown resource')
  const referral = q.get('referral_code')?.toUpperCase() ?? null

  const id = randomToken(24)
  const nowDate = new Date(now * 1000)
  if (Math.random() < 0.01) {
    await deps.db.delete(oauthAuthorizationRequests).where(lt(oauthAuthorizationRequests.expiresAt, nowDate))
  }
  await deps.db.insert(oauthAuthorizationRequests).values({
    id,
    clientId: client.clientId,
    redirectUri,
    scopes,
    state,
    codeChallenge,
    referralCode: referral && REFERRAL_CODE.test(referral) ? referral : null,
    createdAt: nowDate,
    expiresAt: new Date((now + AUTHORIZATION_REQUEST_TTL_SEC) * 1000),
  })
  await rememberClient(deps.db, client.clientId, { name: client.clientName, logoUri: client.logoUri })
  log.info('authorization request stored', { client: client.clientId, scopes: scopes.join(' ') })

  // The consent page is shown every time, prompt=consent or not (design §3.3.2 step 7).
  const consent = new URL(`/${lang}/oauth/consent`, deps.publicOrigin)
  consent.searchParams.set('request', id)
  return new Response(null, { status: 303, headers: { Location: consent.toString(), 'Cache-Control': 'no-store' } })
}
