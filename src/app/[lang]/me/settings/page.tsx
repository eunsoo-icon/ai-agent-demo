import { notFound, redirect } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'

import { ExportWalletButton } from '@/components/account/ExportWalletButton'
import { WithdrawForm } from '@/components/account/WithdrawForm'
import { AuthProvider } from '@/components/auth/AuthProvider'
import { getDictionary } from '@/i18n/dictionary'
import { fill } from '@/i18n/labels'
import { isLocale, type Locale } from '@/i18n/locales'
import { authUiConfig, currentWebSession, sessionAccount, signedInEmail } from '@/server/web/session'

import { withdrawAction } from './actions'

// Settings (design §8.1 /me/settings): wallet export (FR-WAL-05) and withdrawal (FR-ACC-05, UC-07).

export default async function SettingsPage({ params }: PageProps<'/[lang]/me/settings'>) {
  const { lang } = await params
  if (!isLocale(lang)) notFound()
  const dict = getDictionary(lang)
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-12 font-sans">
      <h1 className="text-2xl font-semibold">{dict.settings.title}</h1>
      <Suspense fallback={<p aria-busy="true">…</p>}>
        <Settings lang={lang} />
      </Suspense>
    </main>
  )
}

async function Settings({ lang }: { lang: Locale }) {
  await connection()
  const dict = getDictionary(lang)
  const s = dict.settings
  const session = await currentWebSession()
  const account = session ? await sessionAccount(session) : null
  if (!session || !account) redirect(`/${lang}/login`)
  const email = await signedInEmail(session)
  return (
    <AuthProvider config={authUiConfig()}>
      {email && (
        <p className="mt-4 text-sm">
          {dict.auth.signedInAs}: <strong data-signed-in-as>{email}</strong>
        </p>
      )}
      <section className="mt-8 flex flex-col gap-3" aria-labelledby="export">
        <h2 id="export" className="text-lg font-semibold">
          {s.exportTitle}
        </h2>
        <p className="text-sm">{s.exportText}</p>
        <p className="font-mono text-sm" data-wallet-address={account.walletAddress}>
          {account.walletAddress}
        </p>
        <ExportWalletButton label={s.exportButton} unavailable={s.exportUnavailable} />
      </section>
      <section className="mt-10 rounded border border-red-300 p-4" aria-labelledby="withdraw">
        <h2 id="withdraw" className="text-lg font-semibold text-red-800">
          {s.withdrawTitle}
        </h2>
        <ul className="mt-2 list-disc pl-5 text-sm">
          {s.withdrawNotes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
        <WithdrawForm
          lang={lang}
          action={withdrawAction}
          labels={{
            confirmLabel: fill(s.confirmLabel, s.confirmWord),
            confirmWord: s.confirmWord,
            submit: s.withdrawButton,
            working: s.withdrawing,
            errors: s.errors,
          }}
        />
      </section>
    </AuthProvider>
  )
}
