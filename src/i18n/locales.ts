// Web UI languages (FR-WEB-01, FR-WEB-02, D-02; design §8.3). Shared by the proxy, server code and
// client components, so it has no server-only imports.

export const LOCALES = ['ko', 'en'] as const
export type Locale = (typeof LOCALES)[number]

/** First visit is Korean; Accept-Language is not consulted (FR-WEB-02). */
export const DEFAULT_LOCALE: Locale = 'ko'
export const LANG_COOKIE = 'aq_lang'
export const LANG_COOKIE_MAX_AGE_SEC = 365 * 24 * 60 * 60

export function isLocale(v: unknown): v is Locale {
  return typeof v === 'string' && (LOCALES as readonly string[]).includes(v)
}

/** The locale prefix of a path, or null. `/ko`, `/ko/me` -> 'ko'. */
export function localeOfPath(pathname: string): Locale | null {
  const first = pathname.split('/')[1]
  return isLocale(first) ? first : null
}

/** Where the proxy sends a path without a locale prefix. */
export function localizedPath(pathname: string, cookieValue: string | undefined): string {
  const lang = isLocale(cookieValue) ? cookieValue : DEFAULT_LOCALE
  return pathname === '/' ? `/${lang}` : `/${lang}${pathname}`
}

/**
 * The same page in another language. Only same-site absolute paths are accepted; anything else
 * goes to that language's home, so the switch cannot be used as an open redirect.
 */
export function switchLocalePath(pathname: string, lang: Locale): string {
  if (!pathname.startsWith('/') || pathname.startsWith('//') || pathname.includes('\\')) return `/${lang}`
  const current = localeOfPath(pathname)
  const rest = current ? pathname.slice(current.length + 1) : pathname
  return `/${lang}${rest === '/' ? '' : rest}`
}
