// Whether a finished Privy login should become a web session (POST /api/web/session).
//
// Google sign-in leaves the page for Google and comes back on a fresh page load, so "this page asked
// to sign in" must outlive that redirect: it is kept in sessionStorage (this tab only), not in
// component state. Privy also calls onComplete on every load for a User already signed in to Privy;
// that alone must not sign them in to our site (they may have signed out of it).

const KEY = 'agent-quest:sign-in-requested'

type IntentStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function tabStorage(): IntentStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage
  } catch {
    return null // storage disabled: a fresh login still counts below
  }
}

/** Records, before the login UI opens, that this tab asked to sign in. */
export function markSignInRequested(storage: IntentStorage | null = tabStorage()): void {
  try {
    storage?.setItem(KEY, '1')
  } catch {
    // quota or privacy mode: a fresh login still counts below
  }
}

/** Reads and clears the request mark, so it is used at most once. */
export function takeSignInRequest(storage: IntentStorage | null = tabStorage()): boolean {
  try {
    const requested = storage?.getItem(KEY) === '1'
    storage?.removeItem(KEY)
    return requested
  } catch {
    return false
  }
}

/**
 * A login that finished just now (not one Privy restored from an earlier visit) was started by the
 * User on our page, so it counts even if the mark was lost. A restored one counts only when asked.
 */
export function shouldStartWebSession(requested: boolean, wasAlreadyAuthenticated: boolean): boolean {
  return requested || !wasAlreadyAuthenticated
}
