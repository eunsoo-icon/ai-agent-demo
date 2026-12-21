// `pnpm fake-agent:live` (design §13.2 level 3, §13.4 SC-02): the fake agent against a deployment,
// through the real lookup path (metadata on GitHub Pages, SSRF checks, caches), real Privy sign-in
// and Base Sepolia. The operator signs in with Google in the browser once.
//
//   pnpm fake-agent:live --origin https://<deployment> --signed-out   # discovery + signed-out calls
//   pnpm fake-agent:live --origin https://<deployment>                # + sign-in, one quest, revoke
//
// Options: --quest <id> (default mint-badge), --port <n> (loopback callback, default 47123),
// --user-id <id> (Poppy User ID claim), --yes (do not ask before the join), --no-open.
// Behind Cloudflare WARP, set NODE_EXTRA_CA_CERTS first (Node does not use the macOS keychain).

import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'

import { FakeAgent } from './agent'
import { FlowError, runSignedIn, runSignedOut } from './flow'
import { LEVEL3_OPTIONS, loadAgentEnv } from './level3'

const { values } = parseArgs({
  options: {
    origin: { type: 'string' },
    'signed-out': { type: 'boolean', default: false },
    quest: { type: 'string', default: 'mint-badge' },
    port: { type: 'string', default: '47123' },
    'user-id': { type: 'string', default: 'level3-user' },
    yes: { type: 'boolean', default: false },
    'no-open': { type: 'boolean', default: false },
  },
})

const log = (m: string) => console.log(`[fake-agent] ${m}`)

/** Waits for the browser to come back to http://127.0.0.1:{port}/callback; resolves with that URL. */
function listenForCallback(port: number, timeoutMs: number): { ready: Promise<void>; callback: Promise<string> } {
  let resolveCb!: (url: string) => void
  let rejectCb!: (err: Error) => void
  const callback = new Promise<string>((res, rej) => ((resolveCb = res), (rejectCb = rej)))
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
    if (url.pathname !== '/callback') {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end('agent-quest fake agent: you can close this window.')
    clearTimeout(timer)
    server.close()
    resolveCb(url.href)
  })
  const timer = setTimeout(() => {
    server.close()
    rejectCb(new FlowError(`no sign-in callback within ${timeoutMs / 1000}s`))
  }, timeoutMs)
  const ready = new Promise<void>((res, rej) => {
    server.once('error', rej)
    server.listen(port, '127.0.0.1', () => res())
  })
  return { ready, callback }
}

async function ask(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim())
  } finally {
    rl.close()
  }
}

async function main() {
  if (!values.origin) throw new Error('--origin is required (the deployment, e.g. https://agent-quest.vercel.app)')
  const origin = new URL(values.origin).origin
  if (!origin.startsWith('https://')) log('warning: the origin is not https; only a local stack is expected here')
  const port = Number(values.port)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('--port must be 1024-65535')

  const { clientId, keys } = loadAgentEnv()
  const agent = await FakeAgent.restore(LEVEL3_OPTIONS(clientId), keys)
  const ctx = { origin, agent, log, userId: values['user-id'] }
  const started = Date.now()
  log(`agent ${clientId} -> ${origin}`)

  const out = await runSignedOut(ctx)
  if (values['signed-out']) {
    log(`signed-out run passed in ${Math.round((Date.now() - started) / 1000)}s`)
    return
  }

  const result = await runSignedIn(ctx, {
    questId: values.quest!,
    redirectUri: `http://127.0.0.1:${port}/callback`,
    authorize: async (url) => {
      const { ready, callback } = listenForCallback(port, 10 * 60_000)
      await ready
      log('open this URL, sign in and approve:')
      console.log(`\n  ${url}\n`)
      if (!values['no-open'] && process.platform === 'darwin') execFile('open', [url])
      return callback
    },
    confirmJoin: values.yes
      ? undefined
      : (q) => ask(`[fake-agent] join ${q.id} now? This sends a sponsored Base Sepolia transaction. [y/N] `),
  })
  log(
    `signed-in run passed in ${Math.round((Date.now() - started) / 1000)}s: ${out.quests.length} quest(s) listed, ` +
      `wallet ${result.walletAddress}, points ${result.pointsBefore} -> ${result.pointsAfter}` +
      (result.skipped ? `, join skipped (${result.skipped})` : ''),
  )
}

main().catch((err: unknown) => {
  console.error(`[fake-agent] FAILED: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
