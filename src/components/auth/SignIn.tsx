'use client'

import { useAuth } from './AuthProvider'

export interface SignInLabels {
  signInGoogle: string
  signInTest: string
  testUserName: string
  signingIn: string
  signInFailed: string
}

/** Google sign-in through Privy, or a named test user when AUTH_PROVIDER=fake. */
export function SignIn({ labels }: { labels: SignInLabels }) {
  const auth = useAuth()
  return (
    <form
      className="mt-4 flex flex-wrap items-end gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        // Read from the DOM: the input is uncontrolled, so a name typed before hydration is kept
        // (a controlled input was reset to its default by hydration, and the E2E signed in as it).
        const typed = new FormData(e.currentTarget).get('name')
        auth.signIn(typeof typed === 'string' && typed ? typed : 'tester')
      }}
    >
      {auth.mode === 'fake' && (
        <label className="flex flex-col text-sm">
          {labels.testUserName}
          <input
            name="name"
            defaultValue="tester"
            pattern="[a-z0-9\-]{1,32}"
            required
            className="mt-1 rounded border border-zinc-300 px-2 py-1"
          />
        </label>
      )}
      <button
        type="submit"
        disabled={!auth.ready || auth.busy}
        className="rounded bg-zinc-900 px-4 py-2 text-white disabled:opacity-50"
      >
        {auth.busy ? labels.signingIn : auth.mode === 'fake' ? labels.signInTest : labels.signInGoogle}
      </button>
      {auth.failed && (
        <p role="alert" data-status="error" className="w-full text-sm text-red-700">
          {labels.signInFailed}
        </p>
      )}
    </form>
  )
}

export function SignOut({ label }: { label: string }) {
  const auth = useAuth()
  return (
    <button type="button" onClick={() => void auth.signOut()} className="text-sm underline">
      {label}
    </button>
  )
}
