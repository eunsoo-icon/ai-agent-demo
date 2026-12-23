import 'server-only'

import { createHash } from 'node:crypto'

import type { PrivyClient } from '@privy-io/node'

import { ApiError } from '@/server/http/errors'
import { createLogger } from '@/server/log'

// Who is signing in on the web (design §4.1, §4.2). Privy in production; a fake for tests and local
// end-to-end runs (AUTH_PROVIDER=fake, refused in production by env.ts).

export interface Identity {
  privyUserId: string
  /** Google account subject. Used only to compute the rejoin HMAC (design §4.5); never stored. */
  googleSubject: string
  /** Shown on the consent and settings pages only; never stored (design K-10). */
  email: string
}

export interface IdentityProvider {
  /** Which user directory the ids belong to. A web session is valid only in the realm that made it. */
  readonly realm: string
  /** Verifies a login token from the browser (Privy identity token). */
  verifyLoginToken(token: string): Promise<Identity>
  /** Current identity of a known user, read from the provider at sign-up time. */
  getIdentity(privyUserId: string): Promise<Identity>
  /**
   * Deletes the provider's user after withdrawal (design §4.4, Q-01). Resolves when the user is gone,
   * including when it was already gone; throws when the provider could not be reached.
   */
  deleteUser(privyUserId: string): Promise<void>
}

const log = createLogger('auth')

function rejected(message: string): never {
  throw new ApiError('invalid_request', message)
}

type PrivyUser = Awaited<ReturnType<ReturnType<PrivyClient['users']>['_get']>>

/** Google is the only login method (C-02). A user without a Google account is refused. */
export function identityFromPrivyUser(user: PrivyUser): Identity {
  const google = user.linked_accounts.find((a) => a.type === 'google_oauth')
  if (!google || google.type !== 'google_oauth') rejected('sign in with Google')
  return { privyUserId: user.id, googleSubject: google.subject, email: google.email }
}

export class PrivyIdentityProvider implements IdentityProvider {
  readonly realm: string

  constructor(
    private readonly privy: PrivyClient,
    appId: string,
  ) {
    this.realm = `privy:${appId}`
  }

  async verifyLoginToken(token: string): Promise<Identity> {
    let user: PrivyUser
    try {
      // Checks ES256 signature, iss=privy.io, aud=app id and expiry (design §4.2).
      user = await this.privy.utils().auth().verifyIdentityToken(token)
    } catch (e) {
      // Privy reports a failed key download (JWKS) the same way as a bad signature, so the reason
      // is logged for the operator; locally, a TLS-intercepting proxy is the usual cause.
      log.warn('identity token rejected', { reason: e instanceof Error ? e.message : String(e) })
      rejected('sign-in token is invalid or expired')
    }
    return identityFromPrivyUser(user)
  }

  async getIdentity(privyUserId: string): Promise<Identity> {
    let user: PrivyUser
    try {
      user = await this.privy.users()._get(privyUserId)
    } catch {
      throw new ApiError('temporarily_unavailable', 'could not reach the sign-in provider', { retryAfterSec: 10 })
    }
    return identityFromPrivyUser(user)
  }

  async deleteUser(privyUserId: string): Promise<void> {
    try {
      await this.privy.users().delete(privyUserId)
    } catch (e) {
      if ((e as { status?: number }).status === 404) return
      throw e
    }
  }
}

export const FAKE_LOGIN_PREFIX = 'fake-login:'

/**
 * Test sign-in: the token is `fake-login:<name>`, name = [a-z0-9-]{1,32}. Each name is one stable
 * Google identity, so the same name signs in to the same account.
 */
export class FakeIdentityProvider implements IdentityProvider {
  constructor(readonly realm: string = 'fake') {}

  static identityFor(name: string): Identity {
    const digest = createHash('sha256').update(name).digest('hex')
    return {
      privyUserId: `did:privy:fake-${name}`,
      googleSubject: `fake-google-${digest.slice(0, 20)}`,
      email: `${name}@example.test`,
    }
  }

  async verifyLoginToken(token: string): Promise<Identity> {
    const m = /^fake-login:([a-z0-9-]{1,32})$/.exec(token)
    if (!m) rejected('sign-in token is invalid or expired')
    return FakeIdentityProvider.identityFor(m[1])
  }

  async getIdentity(privyUserId: string): Promise<Identity> {
    const m = /^did:privy:fake-([a-z0-9-]{1,32})$/.exec(privyUserId)
    if (!m) rejected('unknown test user')
    return FakeIdentityProvider.identityFor(m[1])
  }

  /** Deleted test users, and a switch to make deletion fail (the cleanup queue retries it). */
  readonly deleted: string[] = []
  failDeletes = false

  async deleteUser(privyUserId: string): Promise<void> {
    if (this.failDeletes) throw new Error('fake provider unavailable')
    this.deleted.push(privyUserId)
  }
}
