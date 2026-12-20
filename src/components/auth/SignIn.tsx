'use client'

import { useState } from 'react'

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
  const [name, setName] = useState('tester')
  return (
    <form
      className="mt-4 flex flex-wrap items-end gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        auth.signIn(name)
      }}
    >
      {auth.mode === 'fake' && (
        <label className="flex flex-col text-sm">
          {labels.testUserName}
          <input
            name="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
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
