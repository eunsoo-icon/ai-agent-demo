import { notFound } from 'next/navigation'

import { getDictionary } from '@/i18n/dictionary'
import { isLocale } from '@/i18n/locales'

export default async function Home({ params }: PageProps<'/[lang]'>) {
  const { lang } = await params
  if (!isLocale(lang)) notFound()
  const dict = getDictionary(lang)
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-16 font-sans">
      <h1 className="text-3xl font-semibold">{dict.home.title}</h1>
      <p className="mt-4">{dict.home.lead}</p>
      <p className="mt-4 text-zinc-500">{dict.home.points}</p>
      <p className="mt-2 text-zinc-500">{dict.home.testnet}</p>
    </main>
  )
}
