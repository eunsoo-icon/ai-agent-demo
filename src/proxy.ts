import { NextResponse, type NextRequest } from 'next/server'

import { LANG_COOKIE, localeOfPath, localizedPath } from '@/i18n/locales'

// Adds the language prefix to web paths only (design §8.3). Authorization never happens here
// (design §3.2): agent and OAuth routes are excluded by the matcher.
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl
  if (localeOfPath(pathname)) return NextResponse.next()
  const url = request.nextUrl.clone()
  url.pathname = localizedPath(pathname, request.cookies.get(LANG_COOKIE)?.value)
  url.search = search
  return NextResponse.redirect(url, 307)
}

export const config = {
  matcher: ['/((?!api|oauth|poppy|\\.well-known|docs|_next|.*\\..*).*)'],
}
