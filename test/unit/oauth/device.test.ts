import { describe, expect, it } from 'vitest'

import { cleanAgentName, normalizeUserCode } from '@/server/oauth/device'

// Input cleaning of device sign-in (design §18.7.2, §18.7.4; T-07-l).

describe('device sign-in input', () => {
  it.each([
    ['  My\n\tagent  ', 'My agent'],
    ['a\u202Eb\u0000c\u200Bd', 'abcd'],
    ['\u202E\u0007', null],
    [null, null],
    ['<b>x</b>', '<b>x</b>'], // React escapes it
    ['🥒'.repeat(60), '🥒'.repeat(40)],
  ])('cleans the self-given name %j', (raw, out) => expect(cleanAgentName(raw)).toBe(out))

  it.each([['bcdf-ghjk', 'BCDFGHJK'], [' BCDF GHJK ', 'BCDFGHJK'], ['ABCDEFGH', null], ['BCDFGHJ', null], [['BCDFGHJK'], null], ['https://evil.example', null]])(
    'reads the typed code %j',
    (raw, out) => expect(normalizeUserCode(raw)).toBe(out),
  )
})
