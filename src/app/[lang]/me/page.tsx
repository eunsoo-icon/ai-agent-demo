import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'

import { AuthProvider } from '@/components/auth/AuthProvider'
import { SignOut } from '@/components/auth/SignIn'
import { getDictionary } from '@/i18n/dictionary'
import { isLocale, type Locale } from '@/i18n/locales'
import { pointsBalance } from '@/server/api/me'
import { appDeps } from '@/server/context'
import { authUiConfig, currentWebSession, sessionAccount, signedInEmail } from '@/server/web/session'

// My account (design §8.1, §8.2). P3 shows wallet and points; history and referral come with P4-P5.

export default async function MePage({ params }: PageProps<'/[lang]/me'>) {
  const { lang } = await params
  if (!isLocale(lang)) notFound()
  const dict = getDictionary(lang)
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-12 font-sans">
      <h1 className="text-2xl font-semibold">{dict.me.title}</h1>
      <Suspense fallback={<p aria-busy="true">…</p>}>
        <Me lang={lang} />
      </Suspense>
    </main>
  )
}

async function Me({ lang }: { lang: Locale }) {
  await connection() // per request: reads the cookie, the clock and the database
  const dict = getDictionary(lang)
  const session = await currentWebSession()
  const account = session ? await sessionAccount(session) : null
  if (!session || !account) redirect(`/${lang}/login`)
  const [email, points] = await Promise.all([signedInEmail(session), pointsBalance(appDeps().db, account.subjectId)])
  return (
    <AuthProvider config={authUiConfig()}>
      <p className="mt-4 flex flex-wrap items-center gap-3 text-sm">
        {email && (
          <span>
            {dict.auth.signedInAs}: <strong data-signed-in-as>{email}</strong>
          </span>
        )}
        <SignOut label={dict.auth.signOut} />
      </p>
      <dl className="mt-6 grid grid-cols-[auto_1fr] gap-x-6 gap-y-3">
        <dt className="text-zinc-500">{dict.me.wallet}</dt>
        <dd>
          <a
            href={`https://sepolia.basescan.org/address/${account.walletAddress}`}
            target="_blank"
            rel="noreferrer"
            className="font-mono text-sm underline"
            data-wallet-address={account.walletAddress}
          >
            {account.walletAddress}
          </a>
        </dd>
        <dt className="text-zinc-500">{dict.me.points}</dt>
        <dd data-points={points}>{points}</dd>
      </dl>
      <p className="mt-2 text-sm text-zinc-500">{dict.me.pointsNote}</p>
      <p className="mt-6">
        <Link href={`/${lang}/me/agents`} className="underline">
          {dict.me.agents}
        </Link>
      </p>
    </AuthProvider>
  )
}
