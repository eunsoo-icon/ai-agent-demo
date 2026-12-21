'use client'

import { useFormStatus } from 'react-dom'

/** Submit button that says it is working while the join request runs (it can take ~15 s). */
export function JoinButton({ questId, label, workingLabel }: { questId: string; label: string; workingLabel: string }) {
  const { pending } = useFormStatus()
  return (
    <button
      type="submit"
      disabled={pending}
      aria-busy={pending}
      data-join={questId}
      className="mt-2 rounded border border-zinc-400 px-3 py-1 text-sm disabled:opacity-50"
    >
      {pending ? workingLabel : label}
    </button>
  )
}
