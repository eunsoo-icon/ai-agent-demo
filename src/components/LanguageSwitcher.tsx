'use client'

import { usePathname } from 'next/navigation'
import { Suspense } from 'react'

import { setLanguage } from '@/app/[lang]/actions'
import { LOCALES, type Locale } from '@/i18n/locales'

const LABELS: Record<Locale, string> = { ko: '한국어', en: 'English' }

/** The current path, read at request time on routes with per-request params (e.g. a quest page). */
function PathInput() {
  return <input type="hidden" name="path" value={usePathname()} />
}

export function LanguageSwitcher({ current, label }: { current: Locale; label: string }) {
  return (
    <form action={setLanguage} aria-label={label} className="flex items-center gap-1 text-sm">
      {/* Until the path streams in, switching goes to the other language's home page. */}
      <Suspense fallback={<input type="hidden" name="path" value={`/${current}`} />}>
        <PathInput />
      </Suspense>
      {LOCALES.map((lang, i) => (
        <span key={lang} className="flex items-center gap-1">
          {i > 0 && <span aria-hidden="true" className="text-zinc-400">|</span>}
          <button
            type="submit"
            name="lang"
            value={lang}
            aria-current={lang === current ? 'true' : undefined}
            className={lang === current ? 'font-semibold' : 'text-zinc-500 hover:underline'}
          >
            {LABELS[lang]}
          </button>
        </span>
      ))}
    </form>
  )
}
