import {
  getAccessToken, PrivyProvider, useAuthorizationSignature, useLogin, useLogout, useModalStatus, usePrivy, useSendTransaction, useSignTransaction,
} from '@privy-io/react-auth'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { formatEther } from 'viem'
import { baseSepolia } from 'viem/chains'

import { CHECKS, SCENARIOS } from './scenarios.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const EXPLORER = 'https://sepolia.basescan.org'

async function api(path, body) {
  const token = await getAccessToken()
  const res = await fetch(`/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({ error: `http_${res.status}` }))
  if (!res.ok) throw Object.assign(new Error(data.error), { data })
  return data
}

const errorText = (e) => (e?.data ? [e.data.error, e.data.status, e.data.detail].filter(Boolean).join(' ') : [e?.name, e?.code, e?.privyErrorCode, e?.message ?? String(e)].filter(Boolean).join(' | '))

/** Our own confirmation: made only from the server's terms (FR-WAL-18). */
function Confirm({ quote, onAnswer }) {
  const { terms } = quote
  const [left, setLeft] = useState(null)
  useEffect(() => {
    // The server's clock decides; the phone's may be off.
    const end = performance.now() + (terms.expiresAt - terms.now)
    const tick = () => setLeft(Math.max(0, Math.ceil((end - performance.now()) / 1000)))
    tick()
    const t = setInterval(tick, 500)
    return () => clearInterval(t)
  }, [terms])
  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-label="거래 확인">
      <div>
        <h1>이 거래를 실행할까요?</h1>
        {terms.steps.map((s, i) => (
          <div className="step" key={i}>
            <strong>{terms.steps.length > 1 ? `${i + 1}. ` : ''}{s.title}</strong>
            <p>{s.detail}</p>
            <p className="mute">대상: {s.target} <code>{s.to}</code></p>
          </div>
        ))}
        <dl>
          <dt>내 지갑</dt><dd><code>{terms.wallet}</code></dd>
          <dt>네트워크</dt><dd>{terms.network} (테스트넷)</dd>
          <dt>가스</dt><dd>{terms.sponsored ? '서비스가 냄' : '내 테스트 ETH'}</dd>
          <dt>남은 시간</dt><dd>{left === null ? '' : left > 0 ? `${left}초` : '만료됨'}</dd>
        </dl>
        <div className="row">
          <button className="go" disabled={left === 0} onClick={() => onAnswer(true)}>확인하고 서명</button>
          <button onClick={() => onAnswer(false)}>거절</button>
        </div>
      </div>
    </div>
  )
}

function Tests() {
  const { user } = usePrivy()
  const { logout } = useLogout()
  const { sendTransaction } = useSendTransaction()
  const { signTransaction } = useSignTransaction()
  const { generateAuthorizationSignature } = useAuthorizationSignature()
  const { isOpen } = useModalStatus()
  const windows = useRef(0)
  useEffect(() => {
    if (isOpen) windows.current++
  }, [isOpen])

  const [busy, setBusy] = useState(null)
  const [results, setResults] = useState({})
  const [quote, setQuote] = useState(null)
  const answer = useRef(null)
  const wallet = user?.linkedAccounts?.find((a) => a.type === 'wallet' && a.walletClientType === 'privy' && a.chainType === 'ethereum')?.address

  const confirm = useCallback((q) => new Promise((resolve) => {
    answer.current = resolve
    setQuote(q)
  }), [])

  async function waitOnChain(token, sent) {
    for (let i = 0; i < 40; i++) {
      const s = await api('status', { token, ...sent })
      if (s.receipt) return s
      await sleep(1500)
    }
    return { hash: sent.hash ?? null, receipt: null, events: [] }
  }

  async function run(s, isCheck) {
    setBusy(s.id)
    setResults((all) => ({ ...all, [s.id]: undefined }))
    windows.current = 0
    let r, started
    try {
      const q = await api('prepare', { plan: s.plan, mode: s.mode, short: s.short, probe: s.probe, late: s.late })
      if (!isCheck && !(await confirm(q))) {
        r = { outcome: 'declined_on_our_page', good: true, text: '우리 화면에서 거절했습니다. 아무것도 서명하지 않았습니다.' }
      } else {
        started = performance.now()
        const sent = await sign(s, q)
        const chain = await sent.reduce(async (prev, one) => [...(await prev), await waitOnChain(q.token, one)], Promise.resolve([]))
        const done = chain.every((c) => c.receipt === 'success')
        r = {
          outcome: done ? 'success' : chain.some((c) => c.receipt === 'reverted') ? 'reverted' : 'not_confirmed',
          good: done && !isCheck && s.expect !== 'refuse',
          observe: s.expect === 'observe',
          text: `${done ? '체인에서 확인됨' : '체인에서 확인하지 못함'}: ${chain.flatMap((c) => c.events).join(' + ') || '이벤트 없음'}`,
          hashes: chain.map((c) => c.hash).filter(Boolean),
        }
        if (isCheck) r.text = `거절돼야 하는데 전송됐습니다. ${r.text}`
      }
    } catch (e) {
      const low = e?.data?.error === 'insufficient_gas' ? e.data : null
      const refused = isCheck || s.expect === 'refuse'
      // A check only counts when it was the expected party that said no.
      const expected = !low && (s.id === 'X1' ? e?.data?.error === 'terms_expired' : isCheck ? e?.data?.error === 'provider_refused' : refused && !e?.data)
      r = {
        outcome: low ? 'insufficient_gas' : 'error',
        good: expected,
        text: low ? `가스가 부족해 서명을 요청하지 않았습니다. 이 주소로 ${low.network} ${low.coin} 를 ${formatEther(BigInt(low.need) - BigInt(low.have))} 이상 보내 주세요: ${low.address}` : errorText(e),
      }
    }
    r.windows = windows.current
    r.ms = started === undefined ? null : Math.round(performance.now() - started)
    setResults((all) => ({ ...all, [s.id]: r }))
    setBusy(null)
    void api('report', { scenario: s.id, outcome: r.outcome, windows: r.windows, ms: r.ms, detail: r.text, browser: navigator.userAgent }).catch(() => {})
  }

  /** Signs what the User confirmed. Returns what to look up on chain. */
  async function sign(s, q) {
    if (s.mode === 'wallet') {
      const sent = []
      for (const [i, tx] of q.txs.entries()) {
        const step = q.terms.steps[i]
        const { hash } = await sendTransaction(tx, {
          address: q.terms.wallet,
          uiOptions: {
            showWalletUIs: s.ui, isCancellable: true, description: `${step.title}: ${step.detail}`, buttonText: '승인',
            transactionInfo: { title: step.title, action: step.detail, contractInfo: { name: step.target, url: `${EXPLORER}/address/${step.to}` } },
          },
        })
        sent.push({ hash })
      }
      return sent
    }
    if (s.mode === 'sign') {
      const signed = []
      for (const tx of q.txs) signed.push((await signTransaction(tx, { address: q.terms.wallet, uiOptions: { showWalletUIs: false } })).signature)
      return (await api('send', { token: q.token, signed })).hashes.map((hash) => ({ hash }))
    }
    const signature = s.mode === 'auth' ? (await generateAuthorizationSignature(q.request)).signature : undefined
    if (s.wait) await sleep(q.terms.expiresAt - q.terms.now + 1500)
    return [{ transactionId: (await api('send', { token: q.token, signature })).transactionId }]
  }

  const show = (id) => {
    const r = results[id]
    return r && (
      <div className="result" data-result={id}>
        <strong className={r.observe ? '' : r.good ? 'ok' : 'bad'}>{r.observe ? '기록함' : r.good ? '예상대로' : '확인 필요'}</strong> · Privy 창 {r.windows}번{r.ms !== null && ` · ${(r.ms / 1000).toFixed(1)}초`}
        <p style={{ overflowWrap: 'anywhere' }}>{r.text}</p>
        {r.hashes?.map((h) => <p key={h}><a href={`${EXPLORER}/tx/${h}`} target="_blank" rel="noreferrer">거래 보기 {h.slice(0, 10)}…</a></p>)}
      </div>
    )
  }
  const summary = () => [...SCENARIOS, ...CHECKS, { id: 'R' }].filter((s) => results[s.id]).map((s) => {
    const r = results[s.id]
    return `${s.id} ${r.outcome} 창${r.windows} ${r.ms ?? '-'}ms ${r.text}`
  }).join('\n') + `\n${navigator.userAgent}`

  return (
    <>
      <section>
        <p>로그인: {user?.google?.email ?? '확인 중'}</p>
        <p className="mute">시험용 지갑{wallet ? <>: <code>{wallet}</code></> : '을 만드는 중…'}</p>
        <div className="row">
          {wallet && <button onClick={() => void navigator.clipboard.writeText(wallet)}>지갑 주소 복사</button>}
          <button onClick={() => void logout()}>로그아웃</button>
        </div>
      </section>

      {[['가스가 필요 없는 시험', false], ['내 테스트 ETH 로 가스를 내는 시험', true]].map(([title, gas]) => (
        <div key={title}>
          <h2>{title}</h2>
          {gas && <p className="mute">먼저 위 지갑 주소로 Base Sepolia ETH 를 조금(0.001 정도) 보내 주세요. 부족하면 서명을 요청하지 않고 알려 줍니다.</p>}
          <ul>
            {SCENARIOS.filter((s) => s.gas === gas).map((s) => (
              <li className="card" key={s.id} data-scenario={s.id}>
                <strong>{s.id}. {s.title}</strong> <span className="mute">{s.item}</span>
                <p className="mute">{s.help}</p>
                <button className="go" disabled={!wallet || busy !== null} onClick={() => void run(s)}>{busy === s.id ? '진행 중…' : '시작'}</button>
                {show(s.id)}
              </li>
            ))}
          </ul>
        </div>
      ))}

      <h2>자동 검사 ⑤</h2>
      <section>
        <p className="mute">누르면 1분쯤 걸려 일곱 가지를 차례로 확인합니다. 모두 거절돼야 정상입니다. 확인 화면은 뜨지 않습니다.</p>
        <button className="go" disabled={!wallet || busy !== null} onClick={async () => { for (const c of CHECKS) await run(c, true) }}>{CHECKS.some((c) => c.id === busy) ? '진행 중…' : '시작'}</button>
        {CHECKS.map((c) => results[c.id] && <div key={c.id}><p><strong>{c.id}. {c.title}</strong></p>{show(c.id)}</div>)}
      </section>

      <h2>마무리</h2>
      <section>
        <p className="mute">B 와 F 가 남긴 테스트 USDC 사용 허가를 0 으로 되돌립니다.</p>
        <div className="row">
          <button disabled={!wallet || busy !== null} onClick={() => void run({ id: 'R', plan: 'revoke', mode: 'auth' })}>허가 해제</button>
          <button disabled={Object.keys(results).length === 0} onClick={() => void navigator.clipboard.writeText(summary())}>결과 복사</button>
        </div>
        {show('R')}
      </section>
      {quote && <Confirm key={quote.terms.id} quote={quote} onAnswer={(yes) => { setQuote(null); answer.current(yes) }} />}
    </>
  )
}

function App() {
  const { ready, authenticated } = usePrivy()
  const { login } = useLogin()
  return (
    <main>
      <h1>웹 서명 시험</h1>
      <p className="mute">agent-quest 와 별개인 시험 화면입니다. Base Sepolia 테스트넷의 모의 거래만 보냅니다.</p>
      {!ready ? <p aria-busy="true">불러오는 중…</p> : authenticated ? <Tests /> : <button className="go" onClick={() => login()}>Google 로 로그인</button>}
    </main>
  )
}

const root = createRoot(document.getElementById('root'))
try {
  const { appId } = await (await fetch('/api/config')).json()
  root.render(
    <PrivyProvider
      appId={appId}
      config={{ loginMethods: ['google'], embeddedWallets: { ethereum: { createOnLogin: 'users-without-wallets' } }, defaultChain: baseSepolia, supportedChains: [baseSepolia] }}
    >
      <App />
    </PrivyProvider>,
  )
} catch (e) {
  console.error('[user-sign-test] could not start', e)
  root.render(<main><p>시험 서버에 연결하지 못했습니다. 잠시 뒤 다시 열어 주세요.</p></main>)
}
