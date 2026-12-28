import { ChevronRight } from 'lucide-react'
import { Link } from 'react-router'
import type { Book } from '@/features/book/book'
import { openedFrom } from '@/lib/came-from-app'
import { BadgeStamp, GoalRing, Streak, Week } from './parts'
import { achievementsPath } from './path'
import type { Achievements } from './streak'
import { badgeDetail, badgeWords, goalHint, goalTitle, nextBadge } from './words'

const fromHome = openedFrom('/')

/** Untuk Beranda. Seluruh kartu membuka halaman Pencapaian. */
export function TodayCard({
  data,
  book,
  isOffline = false,
}: {
  data: Achievements
  /** Yang sedang dibaca. */
  book?: Book
  isOffline?: boolean
}) {
  const badge = nextBadge(data)
  return (
    <div className="relative rounded-2xl border bg-card p-4 transition-colors has-[a:hover]:bg-accent">
      {/* Dengan huruf besar di layar sempit, tulisannya turun ke bawah lingkarannya. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 pr-9">
        <GoalRing data={data} />
        <div className="min-w-0 flex-[1_1_8rem]">
          <h2 className="leading-snug font-semibold">
            <Link
              to={achievementsPath}
              state={fromHome}
              className="outline-none after:absolute after:inset-0 after:z-1 after:rounded-2xl focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-ring"
            >
              {goalTitle(data)}
              <span className="sr-only">, lihat pencapaian</span>
            </Link>
          </h2>
          <p className="mt-0.5 text-sm text-pretty wrap-anywhere text-muted-foreground">
            {goalHint(data, book, isOffline)}
          </p>
        </div>
        <ChevronRight aria-hidden className="absolute top-4 right-4 size-5 text-muted-foreground" />
      </div>
      <Streak data={data} className="mt-4 border-t pt-3.5" />
      <Week data={data} className="mt-3" />
      {badge && (
        <div className="mt-4 flex items-center gap-3 border-t pt-3.5 text-sm">
          <BadgeStamp badge={badge} className="w-9" />
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
            <p className="min-w-0 flex-[1_1_5rem]">
              <span className="block text-muted-foreground">Lencana berikutnya</span>{' '}
              <span className="block font-semibold">{badgeWords(badge.id).name}</span>
            </p>
            <p className="font-medium">{badgeDetail(badge)}</p>
          </div>
        </div>
      )}
    </div>
  )
}
