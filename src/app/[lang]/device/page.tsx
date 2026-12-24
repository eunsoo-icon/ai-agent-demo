import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'

import { AuthProvider } from '@/components/auth/AuthProvider'
import { DelegatedForm } from '@/components/auth/DelegatedForm'
import { ScopeFieldset } from '@/components/auth/ScopeFieldset'
import { SignIn, SignOut } from '@/components/auth/SignIn'
import { CopyText } from '@/components/CopyText'
import { getDictionary } from '@/i18n/dictionary'
import { delegationLabels, errorLabels, fill, signInLabels } from '@/i18n/labels'
import { isLocale, type Locale } from '@/i18n/locales'
import { ApiError } from '@/server/http/errors'
import { appDeps } from '@/server/context'
import { DEVICE_DURATIONS, findDeviceRequest, normalizeUserCode, showUserCode, type DeviceDuration, type DeviceRequestView } from '@/server/oauth/device'
import { authUiConfig, currentWebSession, requestIp, sessionAccount, signedInEmail } from '@/server/web/session'

import { signUpAction } from '../login/actions'
import { approveDeviceAction, declineDeviceAction } from './actions'

// Approval page of device sign-in (design §18.7.4; RFC 8628 §3.3, RFC 10027 §6.1.14). A GET changes
// nothing about the request: link previews open the link before the User does.

// The address carries a user code. next.config.ts sets no-store, no-referrer and no framing.
export const metadata: Metadata = { robots: { index: false } }

type Props = PageProps<'/[lang]/device'>

export default async function DevicePage({ params, searchParams }: Props) {
  const { lang } = await params
  if (!isLocale(lang)) notFound()
  const dict = getDictionary(lang)
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-12 font-sans">
      <h1 className="text-2xl font-semibold">{dict.device.title}</h1>
      <Suspense fallback={<p aria-busy="true">…</p>}>
        <Device lang={lang} searchParams={searchParams} />
      </Suspense>
    </main>
  )
}

const RESULTS = ['approved', 'approved-month', 'denied']

async function Device({ lang, searchParams }: { lang: Locale; searchParams: Props['searchParams'] }) {
  await connection() // per request: reads the cookie, the clock and the database
  const dict = getDictionary(lang)
  const t = dict.device
  const q = await searchParams

  if (typeof q.result === 'string' && RESULTS.includes(q.result)) {
    const denied = q.result === 'denied'
    return (
      <div className="mt-4 flex flex-col gap-4" data-status={denied ? 'denied' : 'approved'}>
        <p role="status">{denied ? t.denied : t.approved}</p>
        {q.result === 'approved-month' && (
          <section className="flex flex-col gap-2">
            <p className="text-sm">{t.keepHelp}</p>
            <CopyText text={t.keepPrompt} label={dict.referral.copy} copied={dict.referral.copied} testId="keep-token-prompt" />
          </section>
        )}
        {!denied && (
          <Link className="underline" href={`/${lang}/me/agents`}>
            {t.manage}
          </Link>
        )}
      </div>
    )
  }

  if (q.user_code === undefined) return <CodeForm lang={lang} />
  const userCode = normalizeUserCode(q.user_code)
  const session = await currentWebSession()
  const account = session ? await sessionAccount(session) : null
  const deps = appDeps()
  let found: DeviceRequestView
  try {
    found = userCode ? await findDeviceRequest(deps, userCode, { ip: await requestIp(), accountId: account?.id }) : { state: 'not_found' }
  } catch (e) {
    if (!(e instanceof ApiError && e.code === 'rate_limited')) throw e
    return (
      <p role="alert" className="mt-4" data-status="rate-limited">
        {dict.consent.rateLimited}
      </p>
    )
  }
  if (found.state === 'processed') {
    return (
      <p role="status" className="mt-4" data-status="processed">
        {t.processed}
      </p>
    )
  }
  if (found.state === 'not_found') {
    return (
      <>
        <p role="alert" className="mt-4" data-status="not-found">
          {t.notFound}
        </p>
        <CodeForm lang={lang} />
      </>
    )
  }

  const code = showUserCode(found.userCode)
  const email = session ? await signedInEmail(session) : null
  const hidden = (
    <>
      <input type="hidden" name="user_code" value={code} />
      <input type="hidden" name="lang" value={lang} />
    </>
  )
  return (
    <AuthProvider config={authUiConfig()}>
      {session && (
        <p className="mt-6 flex flex-wrap items-center gap-3 text-sm">
          {email && (
            <span>
              {dict.consent.account}: <strong data-signed-in-as>{email}</strong>
            </span>
          )}
          <SignOut label={dict.auth.signOut} />
        </p>
      )}
      {!session && (
        <section className="mt-6">
          <p>{dict.consent.signInFirst}</p>
          <SignIn labels={signInLabels(dict)} />
        </section>
      )}
      {session && !account && (
        <section className="mt-6" data-status="sign-up">
          <p>{t.signUpFirst}</p>
          <DelegatedForm
            action={signUpAction}
            needsDelegation
            delegation={delegationLabels(dict)}
            errors={errorLabels(dict)}
            submitLabel={dict.signup.create}
            workingLabel={dict.consent.working}
          >
            {hidden}
          </DelegatedForm>
        </section>
      )}
      {account && (
        <section data-status="pending">
          <p className="mt-6">{fill(t.request, found.agentName ?? dict.consent.unnamedAgent)}</p>
          <p className="text-sm text-zinc-500">{t.unverified}</p>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt>{t.code}</dt>
            <dd>
              <code data-user-code>{code}</code>
            </dd>
            <dt>{t.started}</dt>
            <dd>{fill(t.minutesAgo, String(Math.max(0, Math.floor((deps.now() - found.startedAt.getTime() / 1000) / 60))))}</dd>
          </dl>
          <p role="note" className="mt-4 rounded bg-amber-50 p-3 text-amber-900">
            {t.warning}
          </p>
          <DelegatedForm
            action={approveDeviceAction}
            needsDelegation={false}
            delegation={delegationLabels(dict)}
            errors={errorLabels(dict)}
            submitLabel={t.approve}
            workingLabel={dict.consent.working}
          >
            {hidden}
            <ScopeFieldset dict={dict} scopes={found.scopes} />
            <fieldset className="flex flex-col gap-2">
              <legend className="font-semibold">{t.durationTitle}</legend>
              {(Object.keys(DEVICE_DURATIONS) as DeviceDuration[]).map((d, i) => (
                <label key={d} className="flex items-center gap-2">
                  <input type="radio" name="duration" value={d} defaultChecked={i === 0} />
                  {t.durations[d]}
                </label>
              ))}
              <p className="text-sm text-zinc-500">{t.durationHelp}</p>
            </fieldset>
            <label className="flex items-start gap-2">
              <input type="checkbox" name="confirm" value="yes" required className="mt-1" />
              {t.confirm}
            </label>
          </DelegatedForm>
          <form action={declineDeviceAction} className="mt-4">
            {hidden}
            <button type="submit" className="rounded border border-zinc-900 px-4 py-2 dark:border-zinc-300">
              {dict.consent.decline}
            </button>
          </form>
        </section>
      )}
    </AuthProvider>
  )
}

function CodeForm({ lang }: { lang: Locale }) {
  const t = getDictionary(lang).device
  return (
    <form method="get" action={`/${lang}/device`} className="mt-6 flex flex-wrap items-end gap-3">
      <label className="flex flex-col gap-1 text-sm">
        {t.enterCode}
        <input name="user_code" autoComplete="off" required maxLength={20} className="w-48 rounded border border-zinc-400 px-2 py-1 font-mono uppercase" />
      </label>
      <button type="submit" className="rounded bg-zinc-900 px-4 py-2 text-white">
        {t.next}
      </button>
    </form>
  )
}
