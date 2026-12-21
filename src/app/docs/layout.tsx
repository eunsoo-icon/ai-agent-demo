import type { Metadata } from 'next'
import { Geist, Geist_Mono } from 'next/font/google'
import Link from 'next/link'

import '../[lang]/globals.css'

// Agent docs live outside /[lang]: English only (D-02, design §8.1), so they have their own root layout.

const geistSans = Geist({ variable: '--font-geist-sans', subsets: ['latin'] })
const geistMono = Geist_Mono({ variable: '--font-geist-mono', subsets: ['latin'] })

export const metadata: Metadata = { title: 'agent-quest for agents' }

export default function DocsLayout({ children }: LayoutProps<'/docs'>) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">
        <header className="mx-auto flex w-full max-w-2xl items-center justify-between px-6 pt-6">
          <Link href="/en" className="font-semibold">
            agent-quest
          </Link>
        </header>
        {children}
      </body>
    </html>
  )
}
