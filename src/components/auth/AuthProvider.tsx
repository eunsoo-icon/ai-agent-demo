'use client'

import {
  getIdentityToken,
  PrivyProvider,
  useExportWallet,
  useLogin,
  useLogout,
  usePrivy,
  useSigners,
  useWallets,
} from '@privy-io/react-auth'
import { useRouter } from 'next/navigation'
import { createContext, useCallback, useContext, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { baseSepolia } from 'viem/chains'

import type { AuthUiConfig } from './config'
import { addFakeSignerAction, removeFakeSignerAction } from './fakeWalletActions'
import { markSignInRequested, shouldStartWebSession, takeSignInRequest } from './signInIntent'

// Sign-in for the web pages that need it (consent, login, me). Components below use `useAuth()`
// only, so they work the same with Privy and with the test-only fake provider.

export interface AuthApi {
  mode: AuthUiConfig['mode']
  ready: boolean
  busy: boolean
  failed: boolean
  /** Starts sign-in. Fake mode takes the test user's name. On success the page re-renders. */
  signIn: (name?: string) => void
  signOut: () => Promise<void>
  /**
   * Adds our signer with our policy to the User's embedded wallet (design §5.4). The server checks
   * the result before it creates the account, so false here only means "not ready yet".
   */
  delegate: () => Promise<boolean>
  /**
   * Removes every signer from the User's wallet, ours included (design §4.4, before withdrawal).
   * The wallet owner signs this in the browser. The server checks the result before it deletes.
   */
  undelegate: () => Promise<boolean>
  /** Opens the wallet provider's export dialog (FR-WAL-05). False in test mode or with no wallet. */
  canExport: boolean
  exportWallet: () => Promise<void>
}

const AuthContext = createContext<AuthApi | null>(null)

export function useAuth(): AuthApi {
  const api = useContext(AuthContext)
  if (!api) throw new Error('useAuth needs AuthProvider')
  return api
}

/** Exchanges a login token for our web session cookie (POST /api/web/session, design §4.2). */
async function createWebSession(token: string): Promise<boolean> {
  const res = await fetch('/api/web/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  })
  return res.ok
}

async function deleteWebSession(): Promise<void> {
  await fetch('/api/web/session', { method: 'DELETE' })
}

function useSessionState() {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const run = useCallback(
    async (getToken: () => Promise<string | null>) => {
      setBusy(true)
      setFailed(false)
      try {
        const token = await getToken()
        if (token && (await createWebSession(token))) {
          router.refresh()
          return
        }
        setFailed(true)
      } catch (e) {
        console.warn('[auth] sign-in failed', e)
        setFailed(true)
      } finally {
        setBusy(false)
      }
    },
    [router],
  )
  return { router, busy, failed, run }
}

const noSubscribe = () => () => {}

/** False in the server HTML and during hydration, true once the page is interactive. */
function useHydrated(): boolean {
  return useSyncExternalStore(noSubscribe, () => true, () => false)
}

function FakeAuth({ children }: { children: ReactNode }) {
  const { router, busy, failed, run } = useSessionState()
  // Not ready until hydrated: a click on the server-rendered button would otherwise submit the
  // form natively and reload the page with the default name (a flaky E2E sign-in as "tester").
  const hydrated = useHydrated()
  const api = useMemo<AuthApi>(
    () => ({
      mode: 'fake',
      ready: hydrated,
      busy,
      failed,
      signIn: (name) => void run(async () => `fake-login:${(name ?? '').trim().toLowerCase()}`),
      signOut: async () => {
        await deleteWebSession()
        router.refresh()
      },
      delegate: () => addFakeSignerAction(),
      undelegate: () => removeFakeSignerAction(),
      canExport: false,
      exportWallet: async () => {},
    }),
    [hydrated, busy, failed, run, router],
  )
  return <AuthContext.Provider value={api}>{children}</AuthContext.Provider>
}

function PrivyAuth({
  delegation,
  children,
}: {
  delegation: Extract<AuthUiConfig, { mode: 'privy' }>['delegation']
  children: ReactNode
}) {
  const { ready, authenticated } = usePrivy()
  const { wallets } = useWallets()
  const { addSigners, removeSigners } = useSigners()
  const { exportWallet } = useExportWallet()
  const { logout } = useLogout()
  const { router, busy, failed, run } = useSessionState()
  // Google sign-in returns on a new page load, so the request mark lives in sessionStorage
  // (signInIntent.ts). Privy also calls onComplete for Users it restored from an earlier visit.
  const { login } = useLogin({
    onComplete: ({ wasAlreadyAuthenticated }) => {
      if (!shouldStartWebSession(takeSignInRequest(), wasAlreadyAuthenticated)) return
      void run(getIdentityToken)
    },
    onError: () => {
      takeSignInRequest()
    },
  })

  const api = useMemo<AuthApi>(
    () => ({
      mode: 'privy',
      ready,
      busy,
      failed,
      signIn: () => {
        if (authenticated) {
          void run(getIdentityToken)
          return
        }
        markSignInRequested()
        login()
      },
      signOut: async () => {
        await deleteWebSession()
        if (authenticated) await logout()
        router.refresh()
      },
      delegate: async () => {
        if (!delegation) return true
        const wallet = wallets.find((w) => w.walletClientType === 'privy')
        if (!authenticated || !wallet) return false
        try {
          await addSigners({
            address: wallet.address,
            signers: [{ signerId: delegation.signerId, policyIds: [delegation.policyId] }],
          })
        } catch (e) {
          // Already added is fine; anything else shows up as wallet_not_ready on the server.
          console.warn('[auth] addSigners failed', e)
        }
        return true
      },
      undelegate: async () => {
        const wallet = wallets.find((w) => w.walletClientType === 'privy')
        if (!authenticated) return false
        if (!wallet) return true
        try {
          await removeSigners({ address: wallet.address })
          return true
        } catch (e) {
          console.warn('[auth] removeSigners failed', e)
          return false
        }
      },
      canExport: authenticated && wallets.some((w) => w.walletClientType === 'privy'),
      exportWallet: async () => {
        const wallet = wallets.find((w) => w.walletClientType === 'privy')
        if (wallet) await exportWallet({ address: wallet.address })
      },
    }),
    [ready, busy, failed, authenticated, run, login, logout, router, delegation, wallets, addSigners, removeSigners, exportWallet],
  )
  return <AuthContext.Provider value={api}>{children}</AuthContext.Provider>
}

export function AuthProvider({ config, children }: { config: AuthUiConfig; children: ReactNode }) {
  if (config.mode === 'fake') return <FakeAuth>{children}</FakeAuth>
  return (
    <PrivyProvider
      appId={config.appId}
      config={{
        loginMethods: ['google'],
        embeddedWallets: { ethereum: { createOnLogin: 'users-without-wallets' } },
        defaultChain: baseSepolia,
        supportedChains: [baseSepolia],
      }}
    >
      <PrivyAuth delegation={config.delegation}>{children}</PrivyAuth>
    </PrivyProvider>
  )
}
