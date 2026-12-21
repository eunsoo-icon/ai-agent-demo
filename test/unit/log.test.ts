import { describe, expect, it } from 'vitest'

import { createLogger, REDACTED, redact, type LogLevel } from '@/server/log'

const JWT = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.c2lnbmF0dXJlLWJ5dGVz'

function capture(level: LogLevel = 'debug') {
  const lines: Array<[LogLevel, string]> = []
  const log = createLogger('poppy', { level, sink: (l, line) => lines.push([l, line]) })
  return { log, lines }
}

describe('createLogger (NFR-OPS-02)', () => {
  it('writes the [subsystem] tag, message and JSON fields', () => {
    const { log, lines } = capture()
    log.warn('session rejected', { reason: 'jti reused', client: 'https://agent.example/agent.json' })
    expect(lines).toEqual([
      ['warn', '[poppy] session rejected {"reason":"jti reused","client":"https://agent.example/agent.json"}'],
    ])
  })

  it('drops lines below the configured level', () => {
    const { log, lines } = capture('warn')
    log.info('noise')
    log.error('boom')
    expect(lines.map(([l]) => l)).toEqual(['error'])
  })

  it('rejects subsystem names that are not lowercase tags', () => {
    expect(() => createLogger('Poppy')).toThrow('invalid log subsystem')
  })

  it('serialises bigint and Error values', () => {
    const { log, lines } = capture()
    log.error('privy request failed', { gas: BigInt(21000), error: new Error('timeout') })
    expect(lines[0][1]).toBe('[poppy] privy request failed {"gas":"21000","error":{"name":"Error","message":"timeout"}}')
  })
})

describe('secret masking (T-03-c)', () => {
  it.each([
    ['Authorization', `Bearer abc.def`],
    ['poppy-session', JWT],
    ['cookie', '__Host-aq_session=abc'],
    ['refresh_token', 'r-123'],
    ['accessToken', 'a-123'],
    ['client_assertion', JWT],
    ['code', 'auth-code'],
    ['code_verifier', 'verifier'],
    ['PRIVY_APP_SECRET', 'secret'],
    ['privateKey', '0xabc'],
    ['private_jwk', '{"d":"..."}'],
  ])('redacts the value of field %s', (key, value) => {
    expect(redact({ [key]: value })).toEqual({ [key]: REDACTED })
  })

  it('redacts secrets in nested objects, arrays and Headers', () => {
    const headers = new Headers({ authorization: 'Bearer xyz', accept: 'application/json' })
    expect(redact({ req: { headers }, list: [{ token: 't' }] })).toEqual({
      req: { headers: { accept: 'application/json', authorization: REDACTED } },
      list: [{ token: REDACTED }],
    })
  })

  it('masks JWTs, bearer credentials and PEM keys inside free text', () => {
    // Built from parts so the repository scan (T-03-a) does not flag this fake key.
    const pem = ['-----BEGIN ', 'PRIVATE KEY-----\nMIGHAgEA\n-----END ', 'PRIVATE KEY-----'].join('')
    const { log, lines } = capture()
    log.error(`bad header Bearer abc123 and ${JWT}`, { detail: `key ${pem} end`, error: new Error(`rejected ${JWT}`) })
    const line = lines[0][1]
    expect(line).not.toContain('abc123')
    expect(line).not.toContain(JWT)
    expect(line).not.toContain('MIGHAgEA')
    expect(line).toContain(`Bearer ${REDACTED}`)
  })

  it('keeps identifiers that are not secrets', () => {
    const txHash = `0x${'ab'.repeat(32)}`
    expect(redact({ failure_code: 'policy_denied', txHash, token_hash_count: 3 })).toEqual({
      failure_code: 'policy_denied',
      txHash,
      token_hash_count: 3,
    })
  })
})
