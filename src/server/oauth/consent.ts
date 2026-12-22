import 'server-only'

import { and, eq, gt, isNull } from 'drizzle-orm'

import { LIMITS } from '../../../config/limits'

import { assertWalletReady, createAccount, findAccount, findAccountByPrivyUser, type Account } from '@/server/accounts/service'
import { recordAudit } from '@/server/audit/audit'
import type { IdentityProvider } from '@/server/auth/identity'
import { attachAccount, type WebSession } from '@/server/auth/webSession'
import { randomToken, sha256 } from '@/server/crypto'
import type { Db } from '@/server/db/client'
import { oauthAuthorizationRequests, oauthCodes, oauthGrants, poppyClients } from '@/server/db/schema'
import { createLogger } from '@/server/log'
import { ipKey } from '@/server/poppy/request'
import { enforce } from '@/server/ratelimit/limiter'
import type { ReferralSource } from '@/server/referrals/service'
import type { WalletService } from '@/server/wallet/service'

import { isScope, sortScopes, type Scope } from './scopes'

// The consent step of Direct Sign-In (spec §4.2, §4.7, §10.8; design §3.3.2 steps 4-6, §8.4).

// 10 minutes, RFC 6749 §4.1.2's recommended maximum. 60 s was too short: Muse asks its user to log in
// between our redirect and the exchange (65 s on 2026-12-22). Single use, PKCE and client
// authentication still bind the code to the agent that asked for it.
export const AUTHORIZATION_CODE_TTL_SEC = 600
const log = createLogger('oauth')

export interface ConsentDeps {
  db: Db
  companyId: string
  identity: IdentityProvider
  wallets: WalletService
  hmacKeys: ReadonlyMap<number, Buffer> | undefined
  now: () => number
}

/** The request is gone: expired, already answered, or never existed. */
export class ConsentRequestGone extends Error {}

/** A first sign-in needs the signing delegation consent (design §5.4) before an account exists. */
export class DelegationConsentRequired extends Error {}

export type AuthorizationRequest = typeof oauthAuthorizationRequests.$inferSelect

export async function getConsentRequest(db: Db, id: string, nowSec: number): Promise<AuthorizationRequest | null> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) return null
  const [row] = await db
    .select()
    .from(oauthAuthorizationRequests)
    .where(
      and(
        eq(oauthAuthorizationRequests.id, id),
        isNull(oauthAuthorizationRequests.consumedAt),
        gt(oauthAuthorizationRequests.expiresAt, new Date(nowSec * 1000)),
      ),
    )
    .limit(1)
  return row ?? null
}

export interface ConsentView {
  requestId: string
  clientId: string
  /** The client_id's domain: the name is the agent's own claim, the domain is what we checked (§8.4). */
  clientDomain: string
  clientName: string | null
  logoUri: string | null
  scopes: Scope[]
  /** Scopes this account already granted this agent, marked but still listed (spec §10.8). */
  previouslyGranted: Scope[]
  referralCode: string | null
  hasAccount: boolean
}

export async function consentView(db: Db, req: AuthorizationRequest, accountId: string | null): Promise<ConsentView> {
  const [client] = await db.select().from(poppyClients).where(eq(poppyClients.clientId, req.clientId)).limit(1)
  let previouslyGranted: Scope[] = []
  if (accountId) {
    const grants = await db
      .select({ scopes: oauthGrants.scopes })
      .from(oauthGrants)
      .where(and(eq(oauthGrants.accountId, accountId), eq(oauthGrants.clientId, req.clientId), isNull(oauthGrants.revokedAt)))
    previouslyGranted = sortScopes(grants.flatMap((g) => g.scopes).filter(isScope))
  }
  return {
    requestId: req.id,
    clientId: req.clientId,
    clientDomain: new URL(req.clientId).host,
    clientName: client?.displayName ?? null,
    logoUri: client?.logoUri ?? null,
    scopes: req.scopes.filter(isScope),
    previouslyGranted,
    referralCode: req.referralCode,
    hasAccount: accountId !== null,
  }
}

function redirectUrl(redirectUri: string, params: Record<string, string | null>, issuer: string): string {
  const url = new URL(redirectUri)
  for (const [k, v] of Object.entries(params)) if (v != null) url.searchParams.set(k, v)
  url.searchParams.set('iss', issuer)
  return url.toString()
}

async function consume(db: Db, id: string, nowSec: number): Promise<AuthorizationRequest> {
  const now = new Date(nowSec * 1000)
  const [row] = await db
    .update(oauthAuthorizationRequests)
    .set({ consumedAt: now })
    .where(
      and(
        eq(oauthAuthorizationRequests.id, id),
        isNull(oauthAuthorizationRequests.consumedAt),
        gt(oauthAuthorizationRequests.expiresAt, now),
      ),
    )
    .returning()
  if (!row) throw new ConsentRequestGone('request expired or already answered')
  return row
}

/** The User declines, or approves no scope (spec §4.7): access_denied, iss included (spec §4.2). */
export async function declineConsent(deps: Pick<ConsentDeps, 'db' | 'companyId' | 'now'>, requestId: string): Promise<string> {
  const req = await consume(deps.db, requestId, deps.now())
  log.info('sign-in declined', { client: req.clientId })
  return redirectUrl(req.redirectUri, { error: 'access_denied', state: req.state }, deps.companyId)
}

/**
 * Finds the signed-in User's account, or creates it when this is their first sign-in (design §4.1).
 * Creation needs our signer on the wallet with exactly our policy, checked on the server (§5.4).
 */
export async function accountForSession(
  deps: ConsentDeps,
  session: WebSession,
  ctx: {
    via: 'agent' | 'web'
    clientId?: string
    ip: string
    delegationAgreed: boolean
    referral?: { code: string; source: ReferralSource }
  },
): Promise<Account> {
  if (session.accountId) {
    const a = await findAccount(deps.db, session.accountId)
    if (a) return a
  }
  const existing = await findAccountByPrivyUser(deps.db, session.privyUserId)
  if (existing) {
    await attachAccount(deps.db, session.idHash, existing.id)
    return existing
  }
  if (!ctx.delegationAgreed) throw new DelegationConsentRequired('signing delegation consent is required to sign up')
  const wallet = await assertWalletReady(
    deps.db,
    await deps.wallets.findUserWallet(session.privyUserId),
    ctx.via,
    new Date(deps.now() * 1000),
  )
  const now = deps.now()
  await enforce(deps.db, LIMITS.newAccountsPerIp, ipKey(ctx.ip), now)
  if (ctx.clientId) await enforce(deps.db, LIMITS.newAccountsPerClient, ctx.clientId, now)
  await enforce(deps.db, LIMITS.newAccountsTotal, 'all', now)
  const identity = await deps.identity.getIdentity(session.privyUserId)
  const { account } = await createAccount(
    deps.db,
    { identity, wallet, via: ctx.via, clientId: ctx.clientId, referral: ctx.referral },
    { hmacKeys: deps.hmacKeys, now: new Date(now * 1000) },
  )
  await attachAccount(deps.db, session.idHash, account.id)
  return account
}

/**
 * The User approves some of the requested scopes (spec §4.7: never more than requested, at least
 * one). Creates the account if needed, then in one transaction: consume the request, a new grant,
 * a one-time code. Returns the redirect back to the agent.
 */
export async function approveConsent(
  deps: ConsentDeps,
  input: {
    requestId: string
    session: WebSession
    approvedScopes: readonly string[]
    ip: string
    /** The delegation checkbox; only read when this sign-in creates the account. */
    delegationAgreed: boolean
    /** The referral code field on the consent page (prefilled from the request or the link cookie). */
    referralCode?: string
  },
): Promise<string> {
  const pending = await getConsentRequest(deps.db, input.requestId, deps.now())
  if (!pending) throw new ConsentRequestGone('request expired or already answered')
  const requested = pending.scopes.filter(isScope)
  const approved = sortScopes(requested.filter((s) => input.approvedScopes.includes(s)))
  if (approved.length === 0) return declineConsent(deps, input.requestId)

  const account = await accountForSession(deps, input.session, {
    via: 'agent',
    clientId: pending.clientId,
    ip: input.ip,
    delegationAgreed: input.delegationAgreed,
    referral: input.referralCode?.trim() ? { code: input.referralCode, source: 'consent' } : undefined,
  })

  const nowSec = deps.now()
  const now = new Date(nowSec * 1000)
  const code = randomToken(32, 'aq_ac_')
  const req = await deps.db.transaction(async (tx) => {
    const r = await consume(tx, input.requestId, nowSec)
    const [grant] = await tx
      .insert(oauthGrants)
      .values({ accountId: account.id, clientId: r.clientId, scopes: approved, createdAt: now })
      .returning({ id: oauthGrants.id })
    await tx.insert(oauthCodes).values({
      codeHash: sha256(code),
      requestId: r.id,
      grantId: grant.id,
      clientId: r.clientId,
      redirectUri: r.redirectUri,
      codeChallenge: r.codeChallenge,
      scopes: approved,
      expiresAt: new Date((nowSec + AUTHORIZATION_CODE_TTL_SEC) * 1000),
    })
    await recordAudit(tx, {
      type: 'agent.connected',
      subjectId: account.subjectId,
      actor: { type: 'user', id: account.id },
      target: { type: 'grant', id: grant.id },
      metadata: { grantId: grant.id, scopes: approved },
      at: now,
    })
    return r
  })
  log.info('sign-in approved', { client: req.clientId, scopes: approved.join(' ') })
  return redirectUrl(req.redirectUri, { code, state: req.state }, deps.companyId)
}
