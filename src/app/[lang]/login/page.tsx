import { notFound, redirect } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'

import { AuthProvider } from '@/components/auth/AuthProvider'
import { DelegatedForm } from '@/components/auth/DelegatedForm'
import { SignIn, SignOut } from '@/components/auth/SignIn'
import { getDictionary } from '@/i18n/dictionary'
import { delegationLabels, errorLabels, signInLabels } from '@/i18n/labels'
import { isLocale, type Locale } from '@/i18n/locales'
import { authUiConfig, currentWebSession, sessionAccount, signedInEmail } from '@/server/web/session'

import { signUpAction } from './actions'

// Google sign-in and web sign-up (design §8.1 /login). A signed-in User with an account goes to /me.

export default async function LoginPage({ params }: PageProps<'/[lang]/login'>) {
  const { lang } = await params
  if (!isLocale(lang)) notFound()
  const dict = getDictionary(lang)
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-12 font-sans">
      <h1 className="text-2xl font-semibold">{dict.signup.title}</h1>
      <p className="mt-3">{dict.signup.lead}</p>
      <Suspense fallback={<p aria-busy="true">…</p>}>
        <Login lang={lang} />
      </Suspense>
    </main>
  )
}

async function Login({ lang }: { lang: Locale }) {
  await connection() // per request: reads the cookie, the clock and the database
  const dict = getDictionary(lang)
  const session = await currentWebSession()
  if (session && (await sessionAccount(session))) redirect(`/${lang}/me`)
  const email = session ? await signedInEmail(session) : null
  return (
    <AuthProvider config={authUiConfig()}>
      {!session ? (
        <SignIn labels={signInLabels(dict)} />
      ) : (
        <>
          <p className="mt-6 flex flex-wrap items-center gap-3 text-sm">
            {email && (
              <span>
                {dict.auth.signedInAs}: <strong data-signed-in-as>{email}</strong>
              </span>
            )}
            <SignOut label={dict.auth.signOut} />
          </p>
          <DelegatedForm
            action={signUpAction}
            needsDelegation
            delegation={delegationLabels(dict)}
            errors={errorLabels(dict)}
            submitLabel={dict.signup.create}
            workingLabel={dict.consent.working}
          >
            <input type="hidden" name="lang" value={lang} />
          </DelegatedForm>
        </>
      )}
    </AuthProvider>
  )
}
