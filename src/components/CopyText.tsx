'use client'

import { useState } from 'react'

/** Visible text with a labelled copy button (design §8.5 rule 1: no icon-only buttons). */
export function CopyText({ text, label, copied, testId }: { text: string; label: string; copied: string; testId?: string }) {
  const [done, setDone] = useState(false)
  return (
    <div className="flex flex-col gap-2">
      <p className="rounded bg-zinc-100 p-3 font-mono text-sm break-all" data-copy={testId}>
        {text}
      </p>
      <button
        type="button"
        className="self-start rounded border border-zinc-400 px-3 py-1 text-sm"
        onClick={() => {
          void navigator.clipboard.writeText(text).then(() => setDone(true))
        }}
      >
        {done ? copied : label}
      </button>
    </div>
  )
}
