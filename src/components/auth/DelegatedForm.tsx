'use client'

import { useActionState, type ReactNode } from 'react'

import type { WebActionError } from '@/server/web/errors'

import { useAuth } from './AuthProvider'

export interface DelegationLabels {
  title: string
  text: string
  agree: string
}

export type ErrorLabels = Record<WebActionError, string>

type State = { error: WebActionError } | null

/**
 * A form that may create the account (design §4.1, §5.4). On a first sign-up it shows the signing
 * delegation consent, adds our signer in the browser, then submits; the server checks both.
 */
export function DelegatedForm({
  action,
  needsDelegation,
  delegation,
  errors,
  submitLabel,
  workingLabel,
  children,
}: {
  action: (prev: State, form: FormData) => Promise<State>
  needsDelegation: boolean
  delegation: DelegationLabels
  errors: ErrorLabels
  submitLabel: string
  workingLabel: string
  children?: ReactNode
}) {
  const auth = useAuth()
  const [state, formAction, pending] = useActionState(async (prev: State, form: FormData): Promise<State> => {
    if (needsDelegation && form.get('delegation') === 'agree' && !(await auth.delegate())) {
      return { error: 'walletNotReady' }
    }
    return action(prev, form)
  }, null)
  return (
    <form action={formAction} className="mt-6 flex flex-col gap-4">
      {children}
      {needsDelegation && (
        <fieldset className="rounded border border-zinc-300 p-4">
          <legend className="px-1 font-semibold">{delegation.title}</legend>
          <p className="text-sm">{delegation.text}</p>
          <label className="mt-3 flex items-center gap-2">
            <input type="checkbox" name="delegation" value="agree" required />
            {delegation.agree}
          </label>
        </fieldset>
      )}
      {state?.error && (
        <p role="alert" data-status="error" className="text-sm text-red-700">
          {errors[state.error]}
        </p>
      )}
      <button
        type="submit"
        disabled={pending}
        className="self-start rounded bg-zinc-900 px-4 py-2 text-white disabled:opacity-50"
      >
        {pending ? workingLabel : submitLabel}
      </button>
    </form>
  )
}
