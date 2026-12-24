import 'server-only'

import type { DelegationLabels, ErrorLabels } from '@/components/auth/DelegatedForm'
import type { SignInLabels } from '@/components/auth/SignIn'

import type { Dictionary } from './dictionary'

// Dictionary slices handed to the client components of the sign-in pages.

export function signInLabels(dict: Dictionary): SignInLabels {
  const { signInGoogle, signInTest, testUserName, signingIn, signInFailed } = dict.auth
  return { signInGoogle, signInTest, testUserName, signingIn, signInFailed }
}

export function delegationLabels(dict: Dictionary): DelegationLabels {
  return dict.delegation
}

export function errorLabels(dict: Dictionary): ErrorLabels {
  const { signInFirst, expired, walletNotReady, delegationRequired, rateLimited, incomplete, failed } = dict.consent
  return { signInFirst, expired, walletNotReady, delegationRequired, rateLimited, incomplete, failed }
}

/** `{name}` in a dictionary string. */
export function fill(template: string, name: string, placeholder = '{name}'): string {
  return template.replaceAll(placeholder, name)
}
