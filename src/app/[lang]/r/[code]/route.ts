import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'

import { isLocale } from '@/i18n/locales'
import { publicOrigin } from '@/server/config/public'
import { normalizeReferralCode } from '@/server/referrals/service'
import { REFERRAL_COOKIE, REFERRAL_COOKIE_MAX_AGE_SEC } from '@/server/web/session'

// Referral link /r/{code} (design §7.2 path 3, §8.1): keeps the code in a cookie for 30 days and
// sends the visitor home, which says the code will be applied at sign-up. A malformed code is
// dropped. The code is checked for real only when the account is created.

export async function GET(_request: Request, ctx: RouteContext<'/[lang]/r/[code]'>) {
  const { lang, code } = await ctx.params
  const locale = isLocale(lang) ? lang : 'ko'
  const ref = normalizeReferralCode(code)
  const home = new URL(`/${locale}`, publicOrigin())
  if (ref) {
    ;(await cookies()).set(REFERRAL_COOKIE, ref, {
      maxAge: REFERRAL_COOKIE_MAX_AGE_SEC,
      httpOnly: true,
      sameSite: 'lax',
      secure: publicOrigin().startsWith('https://'),
      path: '/',
    })
    home.searchParams.set('ref', ref)
  }
  return NextResponse.redirect(home, 303)
}
