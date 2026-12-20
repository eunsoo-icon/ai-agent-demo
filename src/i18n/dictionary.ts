import 'server-only'

import en from './en.json'
import ko from './ko.json'
import type { Locale } from './locales'

export type Dictionary = typeof ko

const DICTIONARIES: Record<Locale, Dictionary> = { ko, en }

export function getDictionary(lang: Locale): Dictionary {
  return DICTIONARIES[lang]
}
