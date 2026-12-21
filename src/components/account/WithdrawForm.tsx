'use client'

import { useRouter } from 'next/navigation'
import { useActionState } from 'react'

import { useAuth } from '@/components/auth/AuthProvider'

type State = { error: 'signInFirst' | 'confirmMismatch' | 'signerStillAttached' | 'failed' } | { done: true } | null

export interface WithdrawLabels {
  confirmLabel: string
  confirmWord: string
  submit: string
  working: string
  errors: Record<'signInFirst' | 'confirmMismatch' | 'signerStillAttached' | 'failed', string>
}

/**
 * Withdrawal (design §4.4): first the browser removes our signer (the wallet owner signs), then the
 * server action checks it and deletes. A typed word guards against a click by mistake (§8.5 rule 5).
 */
export function WithdrawForm({
  lang,
  action,
  labels,
}: {
  lang: string
  action: (prev: State, form: FormData) => Promise<State>
  labels: WithdrawLabels
}) {
  const auth = useAuth()
  const router = useRouter()
  const [state, formAction, pending] = useActionState(async (prev: State, form: FormData): Promise<State> => {
    const typed = form.get('confirm')
    if (typeof typed !== 'string' || typed.trim() !== labels.confirmWord) return { error: 'confirmMismatch' }
    if (!(await auth.undelegate())) return { error: 'signerStillAttached' }
    const result = await action(prev, form)
    if (result && 'done' in result) {
      await auth.signOut()
      router.push(`/${lang}?withdrawn=1`)
    }
    return result
  }, null)
  return (
    <form action={formAction} className="mt-4 flex flex-col gap-3">
      <input type="hidden" name="lang" value={lang} />
      <label className="flex flex-col gap-1 text-sm">
        {labels.confirmLabel}
        <input name="confirm" autoComplete="off" required className="rounded border border-zinc-400 px-2 py-1" />
      </label>
      {state && 'error' in state && (
        <p role="alert" data-status="error" className="text-sm text-red-700">
          {labels.errors[state.error]}
        </p>
      )}
      <button type="submit" disabled={pending} className="self-start rounded border border-red-700 px-3 py-1 text-red-700 disabled:opacity-50">
        {pending ? labels.working : labels.submit}
      </button>
    </form>
  )
}
