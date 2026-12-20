import { describe, expect, it } from 'vitest'

import { isAllowedRedirectUri, matchRedirectUri } from '@/server/oauth/client'
import { parseScopeParam } from '@/server/oauth/scopes'

// redirect_uri rules (spec §4.1, §4.2; RFC 8252 §7.3) and the scope parameter (spec §4.7).

const CLIENT = 'https://agent.example/client.json'

describe('isAllowedRedirectUri', () => {
  it.each([
    ['https://agent.example/cb', true],
    ['https://AGENT.example/cb?x=1', true],
    ['http://127.0.0.1/cb', true],
    ['http://127.0.0.1:8080/cb', true],
    ['http://[::1]/cb', true],
    ['https://evil.example/cb', false],
    ['https://sub.agent.example/cb', false],
    ['http://agent.example/cb', false],
    ['http://localhost/cb', false],
    ['https://127.0.0.1/cb', false],
    ['https://agent.example/cb#frag', false],
    ['https://user:pw@agent.example/cb', false],
    ['not a url', false],
  ])('%s → %s', (uri, ok) => {
    expect(isAllowedRedirectUri(CLIENT, uri)).toBe(ok)
  })
})

describe('matchRedirectUri', () => {
  const registered = ['https://agent.example/cb', 'http://127.0.0.1/cb', 'https://evil.example/cb']

  it('matches exactly', () => {
    expect(matchRedirectUri(CLIENT, registered, 'https://agent.example/cb')).toBe('https://agent.example/cb')
    expect(matchRedirectUri(CLIENT, registered, 'https://agent.example/cb/')).toBeNull()
    expect(matchRedirectUri(CLIENT, registered, 'https://agent.example/cb?x=1')).toBeNull()
  })

  it('ignores only the port of a loopback redirect', () => {
    expect(matchRedirectUri(CLIENT, registered, 'http://127.0.0.1:51234/cb')).toBe('http://127.0.0.1/cb')
    expect(matchRedirectUri(CLIENT, registered, 'http://127.0.0.1:51234/other')).toBeNull()
    expect(matchRedirectUri(CLIENT, registered, 'http://[::1]:51234/cb')).toBeNull()
    expect(matchRedirectUri(CLIENT, registered, 'http://127.0.0.1:51234/cb#x')).toBeNull()
  })

  it('never matches a registered entry the rules do not allow', () => {
    expect(matchRedirectUri(CLIENT, registered, 'https://evil.example/cb')).toBeNull()
  })
})

describe('parseScopeParam', () => {
  it('returns known scopes in canonical order without duplicates', () => {
    expect(parseScopeParam('profile:read quests:read profile:read')).toEqual(['quests:read', 'profile:read'])
  })

  it('refuses a missing, empty or unknown scope', () => {
    for (const raw of [null, '', '   ', 'quests:read admin', 'QUESTS:READ']) expect(parseScopeParam(raw)).toBeNull()
  })
})
