import { notFound } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'

import { AuthProvider } from '@/components/auth/AuthProvider'
import { DelegatedForm } from '@/components/auth/DelegatedForm'
import { SignIn, SignOut } from '@/components/auth/SignIn'
import { getDictionary } from '@/i18n/dictionary'
import { delegationLabels, errorLabels, fill, signInLabels } from '@/i18n/labels'
import { isLocale, type Locale } from '@/i18n/locales'
import { appDeps } from '@/server/context'
import { consentView, getConsentRequest } from '@/server/oauth/consent'
import { SCOPE_HINTS } from '@/server/oauth/scopes'
import { authUiConfig, currentWebSession, referralFromCookie, sessionAccount, signedInEmail } from '@/server/web/session'

import { approveConsentAction, declineConsentAction } from './actions'

// Agent consent (design §8.4; spec §4.2, §4.7, §10.8). Everything here depends on the request and
// the cookie, so the page is one dynamic hole inside the static shell.

export default async function ConsentPage({ params, searchParams }: PageProps<'/[lang]/oauth/consent'>) {
  const { lang } = await params
  if (!isLocale(lang)) notFound()
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-12 font-sans">
      <Suspense fallback={<p aria-busy="true">…</p>}>
        <Consent lang={lang} searchParams={searchParams} />
      </Suspense>
    </main>
  )
}

async function Consent({
  lang,
  searchParams,
}: {
  lang: Locale
  searchParams: PageProps<'/[lang]/oauth/consent'>['searchParams']
}) {
  await connection() // per request: reads the cookie, the clock and the database
  const dict = getDictionary(lang)
  const { request } = await searchParams
  const deps = appDeps()
  const req = typeof request === 'string' ? await getConsentRequest(deps.db, request, deps.now()) : null
  if (!req) {
    return (
      <p role="alert" data-status="expired">
        {dict.consent.expired}
      </p>
    )
  }
  const session = await currentWebSession()
  const account = session ? await sessionAccount(session) : null
  const view = await consentView(deps.db, req, account?.id ?? null)
  const name = view.clientName ?? dict.consent.unnamedAgent
  const email = session ? await signedInEmail(session) : null
  // First sign-up only: the agent's referral_code, else the referral link cookie (design §7.2).
  const referralDefault = account ? null : (view.referralCode ?? (await referralFromCookie()) ?? '')

  return (
    <AuthProvider config={authUiConfig()}>
      <div className="flex items-center gap-4">
        {view.logoUri?.startsWith('https://') && (
          // An agent's own logo on its own host: plain <img>, no Next image proxy, no referrer.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={view.logoUri} alt="" width={48} height={48} referrerPolicy="no-referrer" className="rounded" />
        )}
        <h1 className="text-2xl font-semibold">{fill(dict.consent.title, name)}</h1>
      </div>
      <p className="mt-3 text-sm">
        {dict.consent.agentAddress}: <code data-client-domain={view.clientDomain}>{view.clientDomain}</code>
      </p>
      <p role="note" className="mt-4 rounded bg-amber-50 p-3 text-amber-900">
        {fill(dict.consent.warning, name)}
      </p>

      {!session ? (
        <section className="mt-6">
          <p>{dict.consent.signInFirst}</p>
          <SignIn labels={signInLabels(dict)} />
        </section>
      ) : (
        <>
          <p className="mt-6 flex flex-wrap items-center gap-3 text-sm">
            {email && (
              <span>
                {dict.consent.account}: <strong data-signed-in-as>{email}</strong>
              </span>
            )}
            <SignOut label={dict.auth.signOut} />
          </p>
          <DelegatedForm
            action={approveConsentAction}
            needsDelegation={!account}
            delegation={delegationLabels(dict)}
            errors={errorLabels(dict)}
            submitLabel={dict.consent.approve}
            workingLabel={dict.consent.working}
          >
            <input type="hidden" name="request" value={view.requestId} />
            <fieldset className="flex flex-col gap-3">
              <legend className="font-semibold">{dict.consent.scopesTitle}</legend>
              <p className="text-sm text-zinc-500">{dict.consent.scopesHelp}</p>
              {view.scopes.map((scope) => (
                <label key={scope} className="flex items-start gap-2" data-scope={scope}>
                  <input type="checkbox" name="scope" value={scope} defaultChecked className="mt-1" />
                  <span>
                    <span className="block">{dict.scopes[scope]}</span>
                    <span className="flex flex-wrap gap-2 text-xs">
                      <code>{scope}</code>
                      {SCOPE_HINTS[scope].changes === 'irreversible' && (
                        <span data-hint="irreversible" className="text-red-700">
                          {dict.consent.irreversible}
                        </span>
                      )}
                      {SCOPE_HINTS[scope].personal_data && (
                        <span data-hint="personal-data" className="text-amber-800">
                          {dict.consent.personalData}
                        </span>
                      )}
                      {view.previouslyGranted.includes(scope) && (
                        <span data-hint="previously-granted" className="text-zinc-500">
                          {dict.consent.previouslyGranted}
                        </span>
                      )}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
            {referralDefault !== null && (
              <label className="flex flex-col gap-1 text-sm">
                {dict.consent.referralLabel}
                <input
                  name="referral_code"
                  defaultValue={referralDefault}
                  autoComplete="off"
                  maxLength={16}
                  className="w-48 rounded border border-zinc-400 px-2 py-1 font-mono uppercase"
                />
                <span className="text-xs text-zinc-500">{dict.consent.referralHelp}</span>
              </label>
            )}
          </DelegatedForm>
        </>
      )}

      <form action={declineConsentAction} className="mt-4">
        <input type="hidden" name="request" value={view.requestId} />
        <input type="hidden" name="lang" value={lang} />
        <button type="submit" className="rounded border border-zinc-400 px-4 py-2">
          {dict.consent.decline}
        </button>
      </form>
    </AuthProvider>
  )
}
