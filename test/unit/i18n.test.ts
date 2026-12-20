import { describe, expect, it } from 'vitest'

import { QUESTS } from '../../config/quests'

import { buildOpenApi } from '@/server/api/openapi'
import en from '@/i18n/en.json'
import ko from '@/i18n/ko.json'
import { localeOfPath, localizedPath, switchLocalePath } from '@/i18n/locales'
import { buildPoppyJson } from '@/server/poppy/discovery'

// Web languages (FR-WEB-01, FR-WEB-02; design §8.3) and wording rules (NFR-MKT-01; design §13.3).

function keys(o: unknown, prefix = ''): string[] {
  if (!o || typeof o !== 'object') return [prefix]
  return Object.entries(o).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k))
}

function strings(o: unknown): string[] {
  if (typeof o === 'string') return [o]
  if (Array.isArray(o)) return o.flatMap(strings)
  if (o && typeof o === 'object') return Object.values(o).flatMap(strings)
  return []
}

describe('dictionaries', () => {
  it('have the same keys in Korean and English', () => {
    expect(keys(ko).sort()).toEqual(keys(en).sort())
  })

  it('have no empty strings', () => {
    for (const s of [...strings(ko), ...strings(en)]) expect(s.trim()).not.toBe('')
  })
})

// Words that suggest money from points (D-14). Points and rewards are the only allowed framing.
const FORBIDDEN = [/수입/, /수익/, /돈\s*벌/, /현금\s*보상/, /\bincome\b/i, /\bprofit/i, /\bearn(ing|ings|s)?\b/i, /make money/i, /\bcash reward/i]

describe('NFR-MKT-01 wording', () => {
  const texts = [
    ...strings(ko),
    ...strings(en),
    ...QUESTS.flatMap((q) => [q.title.ko, q.title.en, q.description.ko, q.description.en]),
    ...strings(buildPoppyJson('https://quest.example')),
    ...strings(buildOpenApi('https://quest.example')),
  ]

  it('has text to check', () => {
    expect(texts.length).toBeGreaterThan(20)
  })

  it.each(FORBIDDEN.map((r) => [r.source, r] as const))('never uses %s', (_name, re) => {
    for (const t of texts) expect(t, t).not.toMatch(re)
  })
})

describe('locale paths', () => {
  it('sends first visits to Korean and honours the cookie', () => {
    expect(localizedPath('/', undefined)).toBe('/ko')
    expect(localizedPath('/me', undefined)).toBe('/ko/me')
    expect(localizedPath('/me', 'en')).toBe('/en/me')
    expect(localizedPath('/me', 'fr')).toBe('/ko/me')
  })

  it('reads the locale prefix', () => {
    expect(localeOfPath('/ko')).toBe('ko')
    expect(localeOfPath('/en/me')).toBe('en')
    expect(localeOfPath('/english')).toBeNull()
    expect(localeOfPath('/')).toBeNull()
  })

  it('switches the same page to the other language', () => {
    expect(switchLocalePath('/ko', 'en')).toBe('/en')
    expect(switchLocalePath('/ko/me', 'en')).toBe('/en/me')
    expect(switchLocalePath('/en/leaderboard', 'ko')).toBe('/ko/leaderboard')
  })

  it.each(['//evil.example', 'https://evil.example', '/\\evil.example', 'evil'])('does not redirect off-site for %s', (path) => {
    expect(switchLocalePath(path, 'en')).toBe('/en')
  })
})
