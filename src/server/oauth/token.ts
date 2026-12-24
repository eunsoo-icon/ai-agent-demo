import 'server-only'

import { createHash } from 'node:crypto'

import { and, eq, isNull } from 'drizzle-orm'

import { LIMITS } from '../../../config/limits'

import { sha256 } from '@/server/crypto'
import { oauthAccessTokens, oauthCodes, oauthGrants, oauthRefreshTokens, poppyClients } from '@/server/db/schema'
import { ApiError } from '@/server/http/errors'
import { createLogger, type LogFields } from '@/server/log'
import type { PoppyDeps } from '@/server/poppy/request'
import { PgReplayStore } from '@/server/poppy/stores'
import { enforce } from '@/server/ratelimit/limiter'

import { verifyClientAssertion } from './assertion'
import { NO_STORE, OAuthError } from './errors'
import { isScope, parseScopeParam, sortScopes, type Scope } from './scopes'
import { ACCESS_TOKEN_TTL_SEC, issueAccessToken, issueRefreshToken, revokeGrant, type IssuedTokens } from './tokens'

// POST /oauth/token (RFC 6749 §4.1.3, §6; RFC 7636; spec §4.1, §4.4, §4.5, §4.7; design §3.3.3).

const log = createLogger('oauth')
const CODE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/
const MAX_FORM_BYTES = 16 * 1024
// Credentials never travel in a URL (spec §5.6).
const URL_CREDENTIALS = ['client_assertion', 'code', 'code_verifier', 'device_code', 'refresh_token', 'token']

/** Reads an application/x-www-form-urlencoded body; anything else is invalid_request. */
export async function readForm(request: Request): Promise<URLSearchParams> {
  if (request.method !== 'POST') throw new OAuthError('invalid_request', 'use POST')
  const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (type !== 'application/x-www-form-urlencoded') throw new OAuthError('invalid_request', 'body must be application/x-www-form-urlencoded')
  const query = new URL(request.url).searchParams
  if (URL_CREDENTIALS.some((p) => query.has(p))) throw new OAuthError('invalid_request', 'credentials must not be sent in the URL')
  const text = await request.text()
  if (text.length > MAX_FORM_BYTES) throw new OAuthError('invalid_request', 'body too large')
  return new URLSearchParams(text)
}

export function one(form: URLSearchParams, name: string): string | null {
  const all = form.getAll(name)
  if (all.length > 1) throw new OAuthError('invalid_request', `${name} must appear once`)
  return all[0] ?? null
}

/** Client authentication plus the per-agent rate limit and the block list (spec §4.1). */
export async function authenticateClient(form: URLSearchParams, deps: PoppyDeps): Promise<string> {
  const now = deps.now()
  const clientId = await verifyClientAssertion(form, {
    issuer: deps.companyId,
    keys: deps.keys,
    replay: new PgReplayStore(deps.db, 'assertion'),
    now,
  })
  try {
    await enforce(deps.db, LIMITS.tokenPerClient, clientId, now)
  } catch (err) {
    if (err instanceof ApiError) throw new OAuthError('rate_limited', err.message, err.options.headers ?? {})
    throw err
  }
  const [c] = await deps.db.select({ blocked: poppyClients.blocked }).from(poppyClients).where(eq(poppyClients.clientId, clientId))
  if (c?.blocked) throw new OAuthError('invalid_client', 'this agent is not accepted')
  return clientId
}

function pkceS256(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url')
}

/** spec §4.5: one resource is served, https://{domain}; anything else is invalid_target. */
function checkResource(form: URLSearchParams, publicOrigin: string) {
  const resources = form.getAll('resource')
  if (resources.length > 1 || (resources.length === 1 && resources[0] !== publicOrigin)) {
    throw new OAuthError('invalid_target', 'this service has one resource, its origin')
  }
}

function tokenResponse(body: IssuedTokens): Response {
  return Response.json(body, { headers: NO_STORE })
}

async function exchangeCode(form: URLSearchParams, clientId: string, deps: PoppyDeps): Promise<Response> {
  const code = one(form, 'code')
  const redirectUri = one(form, 'redirect_uri')
  const verifier = one(form, 'code_verifier')
  if (!code || !redirectUri || !verifier) throw new OAuthError('invalid_request', 'code, redirect_uri and code_verifier are required')
  checkResource(form, deps.publicOrigin)
  const nowSec = deps.now()
  const now = new Date(nowSec * 1000)
  const db = deps.db

  const [row] = await db.select().from(oauthCodes).where(eq(oauthCodes.codeHash, sha256(code))).limit(1)
  if (!row || row.clientId !== clientId) throw new OAuthError('invalid_grant', 'unknown authorization code')
  if (row.usedAt) {
    // A replayed code: revoke what it issued (RFC 6749 §4.1.2, design §3.3.3, T-05-c).
    await revokeGrant(db, row.grantId, 'code_reuse', now, { type: 'system' })
    log.warn('authorization code reused, grant revoked', { client: clientId })
    throw new OAuthError('invalid_grant', 'authorization code was already used')
  }
  if (row.expiresAt <= now) throw new OAuthError('invalid_grant', 'authorization code expired')
  if (row.redirectUri !== redirectUri) throw new OAuthError('invalid_grant', 'redirect_uri does not match the authorization request')
  if (!CODE_VERIFIER.test(verifier) || pkceS256(verifier) !== row.codeChallenge) {
    throw new OAuthError('invalid_grant', 'code_verifier does not match')
  }

  return db.transaction(async (tx) => {
    const used = await tx
      .update(oauthCodes)
      .set({ usedAt: now })
      .where(and(eq(oauthCodes.codeHash, row.codeHash), isNull(oauthCodes.usedAt)))
      .returning({ grantId: oauthCodes.grantId })
    if (used.length === 0) throw new OAuthError('invalid_grant', 'authorization code was already used')
    const [grant] = await tx
      .select()
      .from(oauthGrants)
      .where(and(eq(oauthGrants.id, row.grantId), isNull(oauthGrants.revokedAt)))
      .limit(1)
    if (!grant) throw new OAuthError('invalid_grant', 'the sign-in was revoked')
    const scopes = sortScopes(row.scopes.filter(isScope))
    const access = await issueAccessToken(tx, grant, scopes, now)
    const refresh = await issueRefreshToken(tx, grant, now)
    log.info('token issued', { grant: grant.id, scopes: scopes.join(' ') })
    return tokenResponse({ access_token: access, token_type: 'Bearer', expires_in: ACCESS_TOKEN_TTL_SEC, refresh_token: refresh, scope: scopes.join(' ') })
  })
}

async function refresh(form: URLSearchParams, clientId: string, deps: PoppyDeps): Promise<Response> {
  const token = one(form, 'refresh_token')
  if (!token) throw new OAuthError('invalid_request', 'refresh_token is required')
  checkResource(form, deps.publicOrigin)
  const scopeParam = one(form, 'scope')
  const nowSec = deps.now()
  const now = new Date(nowSec * 1000)
  const db = deps.db

  const [row] = await db
    .select({ rt: oauthRefreshTokens, grant: oauthGrants })
    .from(oauthRefreshTokens)
    .innerJoin(oauthGrants, eq(oauthGrants.id, oauthRefreshTokens.grantId))
    .where(eq(oauthRefreshTokens.tokenHash, sha256(token)))
    .limit(1)
  if (!row || row.grant.clientId !== clientId) throw new OAuthError('invalid_grant', 'unknown refresh token')
  if (row.grant.revokedAt) throw new OAuthError('invalid_grant', 'the sign-in was revoked')
  if (row.rt.rotatedAt) {
    // A rotated token came back: someone holds a copy. End the whole family (RFC 9700 §4.14.2, T-05-d).
    await revokeGrant(db, row.grant.id, 'refresh_reuse', now, { type: 'system' })
    log.warn('rotated refresh token reused, grant revoked', { client: clientId })
    throw new OAuthError('invalid_grant', 'refresh token was already used')
  }
  if (row.rt.expiresAt <= now) throw new OAuthError('invalid_grant', 'refresh token expired')

  const granted = sortScopes(row.grant.scopes.filter(isScope))
  let scopes: Scope[] = granted
  if (scopeParam !== null) {
    const asked = parseScopeParam(scopeParam)
    if (!asked || asked.some((s) => !granted.includes(s))) throw new OAuthError('invalid_scope', 'scope must be a subset of the granted scopes')
    scopes = asked
  }

  return db.transaction(async (tx) => {
    const rotated = await tx
      .update(oauthRefreshTokens)
      .set({ rotatedAt: now })
      .where(and(eq(oauthRefreshTokens.tokenHash, row.rt.tokenHash), isNull(oauthRefreshTokens.rotatedAt)))
      .returning({ h: oauthRefreshTokens.tokenHash })
    if (rotated.length === 0) throw new OAuthError('invalid_grant', 'refresh token was already used')
    const access = await issueAccessToken(tx, row.grant, scopes, now)
    const next = await issueRefreshToken(tx, row.grant, now, row.rt.tokenHash)
    return tokenResponse({ access_token: access, token_type: 'Bearer', expires_in: ACCESS_TOKEN_TTL_SEC, refresh_token: next, scope: scopes.join(' ') })
  })
}

/**
 * The shape of a token request for the log: which parameters came, never their secret values
 * (code, code_verifier, client_assertion, refresh_token). Field names avoid the logger's secret-name
 * patterns so the booleans stay readable.
 */
export function describeTokenRequest(request: Request, form: URLSearchParams | null): LogFields {
  const fields: LogFields = {
    contentType: request.headers.get('content-type'),
    dpopProof: request.headers.has('dpop'),
    authScheme: request.headers.get('authorization')?.split(' ')[0] ?? null,
  }
  if (!form) return fields
  return {
    ...fields,
    params: [...new Set(form.keys())].sort(),
    grantType: form.get('grant_type'),
    resource: form.getAll('resource'),
    redirectUri: form.get('redirect_uri'),
    clientIdParam: form.get('client_id'),
    clientAssertionType: form.get('client_assertion_type'),
    scope: form.get('scope'),
  }
}

export async function handleToken(request: Request, deps: PoppyDeps): Promise<Response> {
  let fields = describeTokenRequest(request, null)
  try {
    const form = await readForm(request)
    fields = describeTokenRequest(request, form)
    const clientId = await authenticateClient(form, deps)
    fields.client = clientId
    const grantType = one(form, 'grant_type')
    if (grantType === 'authorization_code') return await exchangeCode(form, clientId, deps)
    if (grantType === 'refresh_token') return await refresh(form, clientId, deps)
    throw new OAuthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token')
  } finally {
    log.info('token request', fields)
  }
}

/**
 * POST /oauth/revoke (RFC 7009, spec §4.6; design §3.3.4). A refresh token revokes its whole
 * sign-in; an access token is deleted. Unknown tokens and other clients' tokens still get 200.
 */
export async function handleRevoke(request: Request, deps: PoppyDeps): Promise<Response> {
  const form = await readForm(request)
  const clientId = await authenticateClient(form, deps)
  const token = one(form, 'token')
  if (!token) throw new OAuthError('invalid_request', 'token is required')
  const hint = one(form, 'token_type_hint')
  const now = new Date(deps.now() * 1000)
  const hash = sha256(token)

  const revokeRefresh = async () => {
    const [row] = await deps.db
      .select({ grantId: oauthGrants.id, clientId: oauthGrants.clientId })
      .from(oauthRefreshTokens)
      .innerJoin(oauthGrants, eq(oauthGrants.id, oauthRefreshTokens.grantId))
      .where(eq(oauthRefreshTokens.tokenHash, hash))
      .limit(1)
    if (!row || row.clientId !== clientId) return false
    if (await revokeGrant(deps.db, row.grantId, 'agent_revoked', now, { type: 'agent', id: clientId })) {
      log.info('sign-in revoked by agent', { client: clientId })
    }
    return true
  }
  const revokeAccess = async () => {
    const rows = await deps.db
      .delete(oauthAccessTokens)
      .where(and(eq(oauthAccessTokens.tokenHash, hash), eq(oauthAccessTokens.clientId, clientId)))
      .returning({ h: oauthAccessTokens.tokenHash })
    return rows.length > 0
  }
  if (hint === 'access_token') {
    if (!(await revokeAccess())) await revokeRefresh()
  } else if (!(await revokeRefresh())) {
    await revokeAccess()
  }
  return new Response(null, { status: 200, headers: NO_STORE })
}
