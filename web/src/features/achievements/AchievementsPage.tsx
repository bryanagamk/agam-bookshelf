import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Award } from 'lucide-react'
import { lazy, Suspense, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { networkError } from '@/api/errors'
import { BackLink } from '@/components/BackLink'
import { LoadFailed } from '@/components/LoadFailed'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useCurrentUser } from '@/features/auth/current-user'
import { readerPath, type Book } from '@/features/book/book'
import { bookQuery } from '@/features/book/queries'
import { Notice } from '@/features/catalog/Notice'
import { continueReadingQuery, READING_SHOWN } from '@/features/home/queries'
import { latestProgress, useOfflineBooks } from '@/features/offline/library'
import { useSavedIds } from '@/features/offline/saved'
import { openedFrom } from '@/lib/came-from-app'
import { BadgeStamp, GoalRing, Streak, Week } from './parts'
import { achievementsPath } from './path'
import { useAchievements } from './queries'
import type { Achievements } from './streak'
import { badgeDetail, badgeWords, goalHint, goalTitle, nextBadge, type Badge } from './words'

/** Tidak dibutuhkan untuk tampilan pertama, jadi dimuat setelahnya. */
const loadDialog = () => import('./GoalDialog')
const GoalDialog = lazy(loadDialog)

const LAYOUT = 'grid grid-cols-1 gap-x-14 gap-y-9 lg:grid-cols-[22rem_minmax(0,1fr)] lg:items-start'
const CARD = 'rounded-2xl border bg-card p-4'

export function Component() {
  const { data, isOffline, error, errorUpdateCount, isFetching, refetch } = useAchievements()
  const reading = useQuery({ ...continueReadingQuery, enabled: !isOffline })
  return (
    <>
      <div className="mb-2">
        <BackLink to="/">Beranda</BackLink>
      </div>
      <PageHeader title="Pencapaian" />
      {data ? (
        <Content data={data} books={reading.data?.items} isOffline={isOffline} />
      ) : data === null ? (
        // Server versi lama, mis. setelah rollback.
        <Notice
          icon={Award}
          title="Pencapaian belum tersedia"
          description="Fitur ini belum tersedia di server yang sedang dipakai."
        />
      ) : isOffline || errorUpdateCount > 0 ? (
        <LoadFailed
          title="Pencapaian gagal dimuat"
          error={isOffline ? networkError() : error}
          isFetching={isFetching}
          onRetry={() => void refetch()}
        />
      ) : (
        <PageSkeleton />
      )}
    </>
  )
}

function Content({
  data,
  books,
  isOffline,
}: {
  data: Achievements
  /** Yang sedang dibaca, yang terakhir lebih dulu. Kosong bila belum diketahui. */
  books: readonly Book[] | undefined
  isOffline: boolean
}) {
  const [isEditing, setIsEditing] = useState(false)
  const [wasOpened, setWasOpened] = useState(false)
  useEffect(() => {
    // Gagal di sini tidak apa-apa: dicoba lagi saat dibuka.
    loadDialog().catch(() => {})
  }, [])
  const next = nextBadge(data)
  return (
    <div className={LAYOUT}>
      <div className="grid grid-cols-1 gap-4">
        <section aria-labelledby="target" className={CARD}>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
            <GoalRing data={data} />
            <div className="min-w-0 flex-[1_1_8rem]">
              <h2 id="target" className="leading-snug font-semibold">
                {goalTitle(data)}
              </h2>
              <p className="mt-0.5 text-sm text-pretty wrap-anywhere text-muted-foreground">
                {goalHint(data, books?.[0], isOffline)}
              </p>
            </div>
          </div>
          <Button
            variant="secondary"
            className="mt-4 w-full rounded-full"
            disabled={isOffline}
            aria-describedby={isOffline ? 'target-offline' : undefined}
            onClick={() => {
              setIsEditing(true)
              setWasOpened(true)
            }}
          >
            Ubah target harian
          </Button>
          {isOffline && (
            <p id="target-offline" className="mt-2 text-center text-sm text-muted-foreground">
              Mengubah target butuh internet.
            </p>
          )}
        </section>
        <section aria-label="Runtutan" className={CARD}>
          <Streak data={data} />
          <Week data={data} className="mt-3.5" />
          <p className="mt-4 text-sm text-muted-foreground">
            {data.longest_streak > 0 && `Terpanjang ${data.longest_streak} hari. `}
            Libur satu hari dalam seminggu tidak memutus runtutan.
          </p>
        </section>
      </div>

      <section aria-labelledby="lencana" className="@container">
        <h2 id="lencana" className="text-xl font-bold tracking-tight">
          Lencana
        </h2>
        {next && <NextBadge badge={next} data={data} books={books} isOffline={isOffline} />}
        <ul className="mt-7 grid grid-cols-3 gap-x-4 gap-y-7 sm:gap-x-8 @max-[15rem]:grid-cols-2">
          {data.badges.map((badge) => (
            <li key={badge.id} className="grid min-w-0 justify-items-center text-center">
              <BadgeStamp badge={badge} className="w-full max-w-28" />
              <span className="mt-2.5 max-w-full text-sm leading-snug font-semibold wrap-anywhere">
                {badgeWords(badge.id).name}
              </span>{' '}
              <span className="mt-0.5 max-w-full text-[0.8125rem] text-muted-foreground">
                {badgeDetail(badge)}
              </span>
            </li>
          ))}
        </ul>
      </section>
      {wasOpened && (
        <Suspense>
          <GoalDialog
            data={data}
            book={books?.[0]}
            open={isEditing}
            onClose={() => setIsEditing(false)}
          />
        </Suspense>
      )}
    </div>
  )
}

/** "Buka" bila tidak diketahui apakah bukunya sudah mulai dibaca; untuk itu tidak ada permintaan. */
function useReadLabel(
  id: number | undefined,
  books: readonly Book[] | undefined,
  isOffline: boolean,
): string {
  const client = useQueryClient()
  const onDevice = useOfflineBooks(useCurrentUser().data?.id)
  if (id === undefined) return 'Buka'
  const saved = onDevice !== 'unreadable' && onDevice?.find((item) => item.id === id)
  const { data: detail, isInvalidated } = client.getQueryState(bookQuery(id).queryKey) ?? {}
  const listed = books?.find((item) => item.id === id)
  const known = [listed, detail, saved && { progress: latestProgress(saved) }]
  if (known.some((item) => item && item.progress?.status === 'reading')) return 'Lanjutkan'
  const isUnread =
    // Daftarnya memuat semua yang sedang dibaca bila tidak penuh.
    (books && books.length <= READING_SHOWN) || (detail && !isInvalidated) || (isOffline && saved)
  return isUnread ? 'Mulai' : 'Buka'
}

function NextBadge({
  badge,
  data: { series },
  books,
  isOffline,
}: {
  badge: Badge
  data: Achievements
  books: readonly Book[] | undefined
  isOffline: boolean
}) {
  const saved = useSavedIds(useCurrentUser().data?.id)
  const book = badge.id === 'series' ? series?.next_book : undefined
  const isLast = badge.target !== null && badge.target - badge.current === 1
  const action = useReadLabel(book?.id, books, isOffline)
  return (
    <div className={`mt-4 flex items-center gap-4 ${CARD}`}>
      <BadgeStamp badge={badge} className="w-18 max-[22rem]:w-14" />
      {/* Dengan huruf besar di layar sempit, tombolnya turun ke bawah tulisannya. */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-3">
        <div className="min-w-0 flex-[1_1_7rem]">
          <p className="text-sm text-muted-foreground">Berikutnya</p>
          <h3 className="leading-snug font-semibold">{badgeWords(badge.id).name}</h3>
          <p className="mt-0.5 text-sm wrap-anywhere text-muted-foreground">
            {book && isLast ? `Tinggal ${book.title}.` : badgeDetail(badge)}
          </p>
        </div>
        {book && (!isOffline || saved.has(book.id)) && (
          <Button asChild className="rounded-full px-4">
            <Link
              to={readerPath(book.id)}
              state={openedFrom(achievementsPath)}
              aria-label={`${action} ${book.title}`}
            >
              {action}
            </Link>
          </Button>
        )}
      </div>
    </div>
  )
}

const PageSkeleton = () => (
  <SkeletonGroup label="Memuat pencapaian…" className={LAYOUT}>
    <div className="grid grid-cols-1 gap-4">
      <Skeleton className="h-39 rounded-2xl" />
      <Skeleton className="h-43 rounded-2xl" />
    </div>
    <div>
      <Skeleton className="h-7 w-28" />
      <Skeleton className="mt-4 h-29 rounded-2xl" />
      <div className="mt-7 grid grid-cols-3 gap-x-4 gap-y-7 sm:gap-x-8">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="grid justify-items-center">
            <Skeleton className="aspect-square w-full max-w-28 rounded-full" />
            <Skeleton className="mt-3 h-4 w-20 max-w-full" />
            <Skeleton className="mt-2 h-3 w-16 max-w-full" />
          </div>
        ))}
      </div>
    </div>
  </SkeletonGroup>
)
