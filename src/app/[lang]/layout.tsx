import type { Metadata } from 'next'
import { Geist, Geist_Mono } from 'next/font/google'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { LanguageSwitcher } from '@/components/LanguageSwitcher'
import { getDictionary } from '@/i18n/dictionary'
import { isLocale, LOCALES } from '@/i18n/locales'

import './globals.css'

const geistSans = Geist({ variable: '--font-geist-sans', subsets: ['latin'] })
const geistMono = Geist_Mono({ variable: '--font-geist-mono', subsets: ['latin'] })

export function generateStaticParams() {
  return LOCALES.map((lang) => ({ lang }))
}

export async function generateMetadata({ params }: LayoutProps<'/[lang]'>): Promise<Metadata> {
  const { lang } = await params
  if (!isLocale(lang)) return {}
  const dict = getDictionary(lang)
  return { title: dict.meta.title, description: dict.meta.description }
}

export default async function RootLayout({ children, params }: LayoutProps<'/[lang]'>) {
  const { lang } = await params
  if (!isLocale(lang)) notFound()
  const dict = getDictionary(lang)
  return (
    <html lang={lang} className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">
        <header className="mx-auto flex w-full max-w-2xl items-center justify-between px-6 pt-6">
          <Link href={`/${lang}`} className="font-semibold">
            agent-quest
          </Link>
          <nav className="flex items-center gap-4 text-sm">
            <Link href={`/${lang}/me`}>{dict.nav.me}</Link>
            <LanguageSwitcher current={lang} label={dict.nav.language} />
          </nav>
        </header>
        {children}
      </body>
    </html>
  )
}
