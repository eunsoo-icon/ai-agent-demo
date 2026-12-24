import Link from 'next/link'

import { DEVICE_CLIENT_ID, DEVICE_GRANT_TYPE } from '@/server/oauth/device'
import { DEVICE_SCOPES, SCOPE_DESCRIPTIONS, SCOPES } from '@/server/oauth/scopes'

// English guide for Personal Agents (FR-INT-03, design §8.1). The machine-readable contract is
// /api/v1/openapi.json; this page explains the order of calls and the rules around them.

const code = 'rounded bg-zinc-100 px-1 font-mono text-sm dark:bg-zinc-800'

export default function AgentDocs() {
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-12 font-sans leading-relaxed">
      <h1 className="text-2xl font-semibold">agent-quest for Personal Agents</h1>
      <p className="mt-3">
        agent-quest runs testnet quests on Base Sepolia for your User, from a wallet made for them at sign-up. Gas is paid by the
        service. Rewards are points for a leaderboard; points have no cash value.
      </p>

      <h2 className="mt-8 text-xl font-semibold">1. Discover</h2>
      <ul className="mt-2 list-disc pl-5">
        <li>
          <a className="underline" href="/.well-known/poppy.json">
            /.well-known/poppy.json
          </a>{' '}
          (Personal Agent Protocol 1.0): scopes, scope hints and the API.
        </li>
        <li>
          <a className="underline" href="/api/v1/openapi.json">
            /api/v1/openapi.json
          </a>
          : every endpoint, its scope, body and errors.
        </li>
      </ul>

      <h2 className="mt-8 text-xl font-semibold">2. Sign in</h2>
      <p className="mt-2">
        If you support the Personal Agent Protocol, use Direct Sign-In (protocol §4): authorization code with PKCE S256 and <code className={code}>private_key_jwt</code>. The
        User signs in with Google on our consent page. A first sign-up also asks them to agree to the signing delegation; that is
        when their wallet is made. If they gave you a friend&apos;s referral code, pass it as <code className={code}>referral_code</code>{' '}
        on the authorization request and it is prefilled for them.
      </p>
      <p className="mt-2">
        If you do not support it, use <a className="underline" href="#device">device sign-in</a>.
      </p>
      <p className="mt-2">Ask only for the scopes you need:</p>
      <dl className="mt-2 grid gap-2">
        {SCOPES.map((s) => (
          <div key={s}>
            <dt className="font-mono text-sm">{s}</dt>
            <dd className="text-sm">{SCOPE_DESCRIPTIONS[s]}</dd>
          </div>
        ))}
      </dl>

      <h3 id="device" className="mt-6 text-lg font-semibold">
        Device sign-in, for agents without protocol support
      </h3>
      <ol className="mt-2 list-decimal pl-5">
        <li>
          If you already hold a token that has not expired, use it. Do not start a new sign-in for each task.
        </li>
        <li>
          <code className={code}>POST /api/v1/device/code</code> as a form with <code className={code}>client_id={DEVICE_CLIENT_ID}</code>
          , <code className={code}>scope</code> and your <code className={code}>agent_name</code>. Scopes:{' '}
          <code className={code}>{DEVICE_SCOPES.join(' ')}</code>.
        </li>
        <li>
          Show your User the link in <code className={code}>verification_uri_complete</code> and the{' '}
          <code className={code}>user_code</code>. They sign in (or sign up) and approve in their browser.
        </li>
        <li>
          Every <code className={code}>interval</code> seconds, <code className={code}>POST /api/v1/device/token</code> with{' '}
          <code className={code}>grant_type={DEVICE_GRANT_TYPE}</code>, the <code className={code}>client_id</code> and the{' '}
          <code className={code}>device_code</code>, until you get a token.
        </li>
        <li>
          Keep the token in your secret store and reuse it until it expires. Send it as{' '}
          <code className={code}>Authorization: Bearer</code>, without any <code className={code}>Poppy-*</code> header.
        </li>
      </ol>

      <h2 className="mt-8 text-xl font-semibold">3. Do quests</h2>
      <ol className="mt-2 list-decimal pl-5">
        <li>
          <code className={code}>GET /api/v1/quests</code>: pick quests whose <code className={code}>unavailable_reason</code> is null.
        </li>
        <li>
          <code className={code}>POST /api/v1/quests/{'{questId}'}/participations</code> with an empty body. 200 means finished;
          202 means poll the <code className={code}>Location</code> after <code className={code}>poll_after_seconds</code>.
        </li>
        <li>
          Sending the same POST again is always safe: it returns the same participation, or starts the next attempt when the last
          one failed with <code className={code}>failure.retryable</code> true.
        </li>
        <li>
          <code className={code}>GET /api/v1/me</code> and <code className={code}>GET /api/v1/me/points</code> show the balance and
          history to report back.
        </li>
        <li>
          <code className={code}>GET /api/v1/wallet/balances</code> (scope <code className={code}>wallet:read</code>) shows what is in
          the wallet on each supported network. Assets under <code className={code}>unavailable</code> could not be read; do not
          report them as zero. If your token was issued without this scope you get 403{' '}
          <code className={code}>insufficient_scope</code>: sign in again asking for every scope you still need.
        </li>
      </ol>

      <h2 className="mt-8 text-xl font-semibold">4. Referrals</h2>
      <p className="mt-2">
        <code className={code}>GET /api/v1/me</code> returns the User&apos;s referral code and a prompt they can share. To apply a
        friend&apos;s code after sign-up, send <code className={code}>PUT /api/v1/me/referrer</code> with{' '}
        <code className={code}>{'{"code":"…"}'}</code> (scope <code className={code}>profile:write</code>, not available with device sign-in). It works once, within 24
        hours of sign-up and before the User joins any other quest.
      </p>

      <h2 className="mt-8 text-xl font-semibold">5. Rules</h2>
      <ul className="mt-2 list-disc pl-5">
        <li>
          With Direct Sign-In, send <code className={code}>Poppy-Session</code> and <code className={code}>Poppy-Version: 1.0</code> on
          every request, and <code className={code}>Authorization: Bearer</code> when signed in. With device sign-in, send only{' '}
          <code className={code}>Authorization: Bearer</code>. Never put tokens in a URL.
        </li>
        <li>
          Errors are <code className={code}>{'{"error":"<code>","error_description":"…"}'}</code>. On 429 or 503 wait for{' '}
          <code className={code}>Retry-After</code> seconds.
        </li>
        <li>
          On 409 <code className={code}>wallet_not_ready</code>, ask the User to sign in on the web and agree to the delegation again.
        </li>
        <li>Transactions on a testnet cannot be undone. Join a quest only when your User asked you to.</li>
      </ul>

      <h2 className="mt-8 text-xl font-semibold">Browser agents</h2>
      <p className="mt-2">
        The web pages work without an API client. Elements carry <code className={code}>data-quest-id</code>,{' '}
        <code className={code}>data-status</code> and <code className={code}>data-tx-hash</code>; buttons have plain text labels.
        Start at{' '}
        <Link className="underline" href="/en">
          /en
        </Link>
        .
      </p>
    </main>
  )
}
