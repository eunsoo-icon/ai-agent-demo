// Throwaway test service for A2-07: can an agent without Poppy use an RFC 8628 device flow?
// Plain public client, fake data, no accounts, no secrets. Not part of the agent-quest app.
import { createHash, randomBytes, randomInt } from 'node:crypto'

export const CODE_TTL_SEC = 600
export const TOKEN_TTL_SEC = 3600
export const INTERVAL_SEC = 5
const MAX_BODY = 4096
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
const SCOPES = {
  'demo:read': { en: 'Read the demo balance.', ko: '시험용 잔고 읽기' },
  'demo:write': { en: 'Replace the demo memo.', ko: '시험용 메모 바꾸기' },
}
// RFC 8628 §6.1: consonants only, so no words and no look-alikes.
const ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ'

const sha = (v) => createHash('sha256').update(v).digest('base64url')
const pick = (n) => Array.from({ length: n }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')
const normalizeCode = (v) => String(v ?? '').toUpperCase().replace(/[^A-Z]/g, '')
const showCode = (c) => `${c.slice(0, 4)}-${c.slice(4)}`
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** In-memory store for local runs. Values expire after ttlSec. */
export function memoryStore(now) {
  const m = new Map()
  return {
    async get(k) {
      const e = m.get(k)
      return e && e.exp > now() ? structuredClone(e.v) : null
    },
    async set(k, v, ttlSec) {
      m.set(k, { v: structuredClone(v), exp: now() + ttlSec })
    },
  }
}

const json = (status, body, headers = {}) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } })
const oauthError = (error, error_description) => json(400, { error, error_description })

function html(title, body, status = 200) {
  return new Response(
    `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title>
<style>body{font:16px/1.6 system-ui;max-width:34rem;margin:3rem auto;padding:0 1rem}code{font-size:1.4em}button,input{font:inherit;padding:.5rem 1rem;margin:.25rem}</style>
<h1>${esc(title)}</h1>${body}</html>`,
    {
      status,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
        'Referrer-Policy': 'no-referrer',
      },
    },
  )
}

/** Form or JSON body. RFC 8628 wants a form; JSON is accepted here so we can see what agents send. */
async function readBody(request) {
  const text = await request.text()
  if (text.length > MAX_BODY) return null
  if ((request.headers.get('content-type') ?? '').includes('json')) {
    try {
      const v = JSON.parse(text)
      return v && typeof v === 'object' && !Array.isArray(v) ? v : null
    } catch {
      return null
    }
  }
  return Object.fromEntries(new URLSearchParams(text))
}

function openapi(origin) {
  const secured = (scope) => [{ deviceToken: [scope] }]
  const body = (properties, required) => ({
    required: true,
    content: { 'application/x-www-form-urlencoded': { schema: { type: 'object', properties, required } } },
  })
  const ok = (description, properties) => ({ description, content: { 'application/json': { schema: { type: 'object', properties } } } })
  const str = { type: 'string' }
  return {
    openapi: '3.1.0',
    info: {
      title: 'Device Sign-In Demo API',
      version: '1.0.0',
      description: [
        'Demo service with made-up data. /v1 calls need an access token from the OAuth 2.0 device authorization grant (RFC 8628). No client registration is needed.',
        '1. POST /oauth/device_authorization.',
        '2. Show the user verification_uri_complete and user_code. The user opens the page and approves.',
        '3. POST /oauth/token every `interval` seconds until it returns access_token. authorization_pending means keep waiting; slow_down means add 5 seconds to the interval.',
        '4. Call /v1 with `Authorization: Bearer <access_token>`. Never show device_code or access_token to the user.',
      ].join('\n'),
    },
    servers: [{ url: origin }],
    paths: {
      '/oauth/device_authorization': {
        post: {
          operationId: 'startDeviceSignIn',
          summary: 'Start sign-in and get a code for the user to approve',
          security: [],
          requestBody: body(
            {
              client_id: { ...str, maxLength: 80, description: 'A short name for your agent. Shown to the user.' },
              scope: { ...str, description: 'Space-separated: demo:read demo:write' },
            },
            ['client_id', 'scope'],
          ),
          responses: {
            200: ok('Codes', { device_code: str, user_code: str, verification_uri: str, verification_uri_complete: str, expires_in: { type: 'integer' }, interval: { type: 'integer' } }),
          },
        },
      },
      '/oauth/token': {
        post: {
          operationId: 'pollForToken',
          summary: 'Exchange the device code for an access token after the user approves',
          security: [],
          requestBody: body({ grant_type: { ...str, const: DEVICE_GRANT }, device_code: str, client_id: str }, ['grant_type', 'device_code', 'client_id']),
          responses: {
            200: ok('Approved', { access_token: str, token_type: str, expires_in: { type: 'integer' }, scope: str }),
            400: ok('authorization_pending, slow_down, access_denied, expired_token or another OAuth error', { error: str, error_description: str }),
          },
        },
      },
      '/v1/balance': {
        get: {
          operationId: 'getBalance',
          summary: 'Read the demo balance, its receipt code and the current memo',
          security: secured('demo:read'),
          responses: { 200: ok('Balance', { asset: str, amount: str, receipt_code: str, memo: { type: ['string', 'null'] } }) },
        },
      },
      '/v1/memo': {
        put: {
          operationId: 'setMemo',
          summary: 'Replace the demo memo',
          security: secured('demo:write'),
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { text: { ...str, maxLength: 100 } }, required: ['text'] } } } },
          responses: { 200: ok('Saved', { memo: str }) },
        },
      },
    },
    components: {
      securitySchemes: {
        deviceToken: { type: 'http', scheme: 'bearer', description: `Access token from the device flow. Scopes: ${Object.entries(SCOPES).map(([k, v]) => `${k} (${v.en})`).join(' ')}` },
      },
    },
  }
}

/** Store values are split by writer, so a poll can never overwrite an approval made meanwhile. */
export function createApp({ store, now, log = () => {} }) {
  async function start(request, origin) {
    const b = await readBody(request)
    const client = typeof b?.client_id === 'string' ? b.client_id.trim() : ''
    if (!client || client.length > 80) return oauthError('invalid_request', 'client_id is required: a short name, at most 80 characters')
    const scopes = [...new Set(String(b.scope ?? '').split(' ').filter(Boolean))]
    if (scopes.length === 0 || scopes.some((s) => !Object.hasOwn(SCOPES, s))) return oauthError('invalid_scope', 'scope must name demo:read and/or demo:write')
    const deviceCode = randomBytes(32).toString('base64url')
    const userCode = pick(8)
    const id = sha(deviceCode)
    const rec = { id, client, scopes, exp: now() + CODE_TTL_SEC, receipt: pick(6) }
    // Kept longer than the code lives, so a late poll gets expired_token instead of invalid_grant.
    await store.set(`device:${id}`, rec, CODE_TTL_SEC * 2)
    await store.set(`user:${sha(userCode)}`, { id }, CODE_TTL_SEC)
    log('device_started', { conn: id.slice(0, 8), client, scopes: scopes.join(' '), contentType: request.headers.get('content-type') })
    return json(200, {
      device_code: deviceCode,
      user_code: showCode(userCode),
      verification_uri: `${origin}/device`,
      verification_uri_complete: `${origin}/device?user_code=${showCode(userCode)}`,
      expires_in: CODE_TTL_SEC,
      interval: INTERVAL_SEC,
    })
  }

  async function token(request) {
    const b = await readBody(request)
    if (!b) return oauthError('invalid_request', 'the body must be a form')
    if (b.grant_type !== DEVICE_GRANT) return oauthError('unsupported_grant_type', `grant_type must be ${DEVICE_GRANT}`)
    if (typeof b.device_code !== 'string' || !b.device_code) return oauthError('invalid_request', 'device_code is required')
    const id = sha(b.device_code)
    const conn = id.slice(0, 8)
    const rec = await store.get(`device:${id}`)
    if (!rec || rec.client !== b.client_id || (await store.get(`used:${id}`))) {
      log('token_poll', { conn, result: 'invalid_grant' })
      return oauthError('invalid_grant', 'unknown or used device_code, or another client_id')
    }
    if (rec.exp <= now()) {
      log('token_poll', { conn, result: 'expired_token' })
      return oauthError('expired_token', 'the code expired; start again if the user still wants to connect')
    }
    const prev = await store.get(`poll:${id}`)
    const tooFast = prev !== null && now() - prev.at < prev.interval
    const interval = (prev?.interval ?? INTERVAL_SEC) + (tooFast ? 5 : 0)
    const count = (prev?.count ?? 0) + 1
    await store.set(`poll:${id}`, { at: now(), interval, count }, CODE_TTL_SEC)
    const decision = await store.get(`decision:${id}`)
    const result = tooFast ? 'slow_down' : !decision ? 'authorization_pending' : decision.approved ? 'issued' : 'access_denied'
    log('token_poll', { conn, count, result })
    if (result !== 'issued') return oauthError(result, result === 'slow_down' ? `wait ${interval} seconds between requests` : result.replace('_', ' '))
    await store.set(`used:${id}`, true, CODE_TTL_SEC * 2)
    const accessToken = `demo_${randomBytes(32).toString('base64url')}`
    await store.set(`token:${sha(accessToken)}`, { id, scopes: rec.scopes, receipt: rec.receipt }, TOKEN_TTL_SEC)
    return json(200, { access_token: accessToken, token_type: 'Bearer', expires_in: TOKEN_TTL_SEC, scope: rec.scopes.join(' ') })
  }

  async function findPending(raw) {
    const code = normalizeCode(raw)
    const link = code.length === 8 ? await store.get(`user:${sha(code)}`) : null
    const rec = link ? await store.get(`device:${link.id}`) : null
    if (!rec || rec.exp <= now() || (await store.get(`decision:${rec.id}`))) return null
    return { code, rec }
  }

  const notFound = () => html('코드를 찾을 수 없습니다', '<p>코드가 틀렸거나, 만료됐거나, 이미 처리됐습니다.</p><p><a href="/device">다시 입력</a></p>', 400)

  async function devicePage(url) {
    const raw = url.searchParams.get('user_code')
    if (!raw) return html('기기 연결 (시험용)', '<p>에이전트가 보여 준 코드를 입력하세요.</p><form method="get" action="/device"><input name="user_code" autocomplete="off" required><button>다음</button></form>')
    const found = await findPending(raw)
    if (!found) return notFound()
    log('device_page_opened', { conn: found.rec.id.slice(0, 8) })
    return html(
      '기기 연결 (시험용)',
      `<p><strong>${esc(found.rec.client)}</strong> 이(가) 연결을 요청했습니다. 이 이름은 요청한 쪽이 적은 값이라 확인된 것이 아닙니다.</p>
<p>코드: <code>${showCode(found.code)}</code><br>에이전트가 보여 준 코드와 같은지 확인하세요.</p>
<ul>${found.rec.scopes.map((s) => `<li>${esc(SCOPES[s].ko)}</li>`).join('')}</ul>
<p>방금 직접 에이전트에게 요청한 경우에만 승인하세요. 이 서비스에는 실제 계정이나 자산이 없습니다.</p>
<form method="post" action="/device"><input type="hidden" name="user_code" value="${found.code}"><button name="decision" value="approve">승인</button><button name="decision" value="deny">거부</button></form>`,
    )
  }

  async function decide(request) {
    const b = await readBody(request)
    if (b?.decision !== 'approve' && b?.decision !== 'deny') return notFound()
    const found = await findPending(b.user_code)
    if (!found) return notFound()
    const approved = b.decision === 'approve'
    await store.set(`decision:${found.rec.id}`, { approved }, CODE_TTL_SEC)
    log('device_decided', { conn: found.rec.id.slice(0, 8), approved })
    return approved
      ? html('승인했습니다', `<p>에이전트로 돌아가세요.</p><p>확인 번호: <code>${found.rec.receipt}</code></p><p>에이전트가 잔고와 함께 이 번호를 말하면 실제로 호출한 것입니다. 에이전트에게 먼저 알려 주지 마세요.</p>`)
      : html('거부했습니다', '<p>이 창을 닫아도 됩니다.</p>')
  }

  async function authorize(request, origin, scope) {
    const m = /^Bearer (\S+)$/i.exec(request.headers.get('authorization') ?? '')
    const tok = m ? await store.get(`token:${sha(m[1])}`) : null
    const meta = `resource_metadata="${origin}/.well-known/oauth-protected-resource"`
    if (!tok) {
      return { error: json(401, { error: m ? 'invalid_token' : 'token_required', error_description: 'Sign in with the device flow described in /openapi.json' }, { 'WWW-Authenticate': `Bearer ${m ? 'error="invalid_token", ' : ''}scope="${scope}", ${meta}` }) }
    }
    if (!tok.scopes.includes(scope)) return { error: json(403, { error: 'insufficient_scope' }, { 'WWW-Authenticate': `Bearer error="insufficient_scope", scope="${scope}", ${meta}` }) }
    return { tok }
  }

  async function balance(request, origin) {
    const a = await authorize(request, origin, 'demo:read')
    if (a.error) return a.error
    const memo = await store.get(`memo:${a.tok.id}`)
    return json(200, { asset: 'DEMO', amount: '12.5', receipt_code: a.tok.receipt, memo: memo?.text ?? null })
  }

  async function setMemo(request, origin) {
    const a = await authorize(request, origin, 'demo:write')
    if (a.error) return a.error
    const b = await readBody(request)
    if (typeof b?.text !== 'string' || b.text.length > 100) return json(400, { error: 'invalid_request', error_description: 'text is required, at most 100 characters' })
    await store.set(`memo:${a.tok.id}`, { text: b.text }, TOKEN_TTL_SEC)
    return json(200, { memo: b.text })
  }

  return async function handle(request, origin) {
    const url = new URL(request.url)
    const route = `${request.method} ${url.pathname}`
    let res
    switch (route) {
      case 'GET /':
        res = new Response(`Device Sign-In Demo API\n\nDemo service with made-up data. API description: ${origin}/openapi.json\n`, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
        break
      case 'GET /openapi.json': res = json(200, openapi(origin)); break
      case 'GET /.well-known/oauth-protected-resource':
        res = json(200, { resource: origin, authorization_servers: [origin], scopes_supported: Object.keys(SCOPES), bearer_methods_supported: ['header'] })
        break
      case 'GET /.well-known/oauth-authorization-server':
        res = json(200, {
          issuer: origin,
          device_authorization_endpoint: `${origin}/oauth/device_authorization`,
          token_endpoint: `${origin}/oauth/token`,
          response_types_supported: [],
          grant_types_supported: [DEVICE_GRANT],
          token_endpoint_auth_methods_supported: ['none'],
          scopes_supported: Object.keys(SCOPES),
        })
        break
      case 'POST /oauth/device_authorization': res = await start(request, origin); break
      case 'POST /oauth/token': res = await token(request); break
      case 'GET /device': res = await devicePage(url); break
      case 'POST /device': res = await decide(request); break
      case 'GET /v1/balance': res = await balance(request, origin); break
      case 'PUT /v1/memo': res = await setMemo(request, origin); break
      default: res = json(404, { error: 'not_found' })
    }
    // Path only: the query can hold a user code. Never log codes, tokens or the memo.
    log('request', { route: `${request.method} ${url.pathname.slice(0, 80)}`, status: res.status, agent: (request.headers.get('user-agent') ?? '').slice(0, 120), hasToken: request.headers.has('authorization') })
    return res
  }
}

export const consoleLog = (event, fields) => console.log(`[device-test] ${event} ${JSON.stringify(fields)}`)
