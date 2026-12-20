import { QUESTS } from '@/lib/quests'

export default function Home() {
  return (
    <main className="mx-auto max-w-2xl px-6 py-16 font-sans">
      <h1 className="text-3xl font-semibold">agent-quest</h1>
      <p className="mt-2 text-zinc-500">Quests your personal agent can do for you.</p>
      <ul className="mt-10 space-y-4">
        {QUESTS.map((q) => (
          <li key={q.id} className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
            <div className="flex items-baseline justify-between gap-4">
              <h2 className="font-medium">{q.title}</h2>
              <span className="shrink-0 text-sm text-zinc-500">{`+${q.points} pts`}</span>
            </div>
            <p className="mt-1 text-sm text-zinc-500">{q.description}</p>
          </li>
        ))}
      </ul>
    </main>
  )
}
