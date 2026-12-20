'use server'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'

import { isLocale, LANG_COOKIE, LANG_COOKIE_MAX_AGE_SEC, switchLocalePath } from '@/i18n/locales'

/** Language button (design §8.3): remember the choice for a year and show the same page in it. */
export async function setLanguage(formData: FormData) {
  const lang = formData.get('lang')
  const path = formData.get('path')
  if (!isLocale(lang)) return
  ;(await cookies()).set(LANG_COOKIE, lang, {
    maxAge: LANG_COOKIE_MAX_AGE_SEC,
    sameSite: 'lax',
    path: '/',
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
  })
  redirect(switchLocalePath(typeof path === 'string' ? path : '/', lang))
}
