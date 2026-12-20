// What the browser needs to sign in (shared by the server pages and the client components).
// Privy mode loads the Privy SDK; fake mode (tests only, AUTH_PROVIDER=fake) never does.

export type AuthUiConfig =
  | { mode: 'fake' }
  | {
      mode: 'privy'
      appId: string
      /** Our signer and policy to add at sign-up (design §5.4); null when WALLET_PROVIDER=fake. */
      delegation: { signerId: string; policyId: string } | null
    }
