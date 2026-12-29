import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import {
  Fragment,
  lazy,
  Suspense,
  useEffect,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react'
import { Link, Navigate, useLocation } from 'react-router'
import { networkError } from '@/api/errors'
import type { components } from '@/api/schema'
import { BookCover } from '@/components/BookCover'
import { LoadFailed } from '@/components/LoadFailed'
import { PrivateMark } from '@/components/PrivateMark'
import { Button } from '@/components/ui/button'
import { Celebrations } from '@/features/achievements/Celebrations'
import { useAchievements } from '@/features/achievements/queries'
import { TodayCard } from '@/features/achievements/TodayCard'
import { useCurrentUser } from '@/features/auth/current-user'
import { useOffline } from '@/features/auth/use-offline'
import { bookPath, readerPath, seriesNumber, type Book } from '@/features/book/book'
import {
  catalogPath,
  catalogWith,
  movedToCatalog,
  recentlyReadPath,
} from '@/features/catalog/catalog-path'
import { EmptyLibrary } from '@/features/catalog/EmptyLibrary'
import { mostUsedQuery } from '@/features/catalog/queries'
import { OfflineMark } from '@/features/offline/OfflineMark'
import { useSavedIds } from '@/features/offline/saved'
import { reloadPage } from '@/lib/reload'
import { usePageTitle } from '@/lib/use-page-title'
import { cn } from '@/lib/utils'
import { fromHome } from './from-home'
import { Hero, PercentBar, Section, SectionFailed, TodaySection, Top } from './parts'
import {
  continueReadingQuery,
  continueSeriesQuery,
  NEWEST_SHOWN,
  newestQuery,
  READING_SHOWN,
} from './queries'
import { GridSkeleton, HeroSkeleton, HomeSkeleton, RowSkeleton, TodaySkeleton } from './skeletons'

type StartedSeries = components['schemas']['StartedSeries']
type Series = components['schemas']['Series']

const OfflineHome = lazy(() =>
  import('./OfflineHome').catch(() => ({
    /** Aplikasinya sendiri belum tersimpan di perangkat ini. */
    default: () => (
      <LoadFailed
        title="Beranda gagal dimuat"
        error={networkError()}
        isFetching={false}
        onRetry={() => void reloadPage()}
      />
    ),
  })),
)

export function Component() {
  // Di sini, bukan di `loader`: hanya begini tombol kembali benar untuk tautan baru maupun riwayat lama.
  const moved = movedToCatalog(useLocation())
  return moved ? <Navigate to={moved} replace /> : <HomePage />
}

function HomePage() {
  usePageTitle('Beranda')
  const isOffline = useOffline()
  return (
    <>
      <h1 className="sr-only">Beranda</h1>
      {isOffline ? (
        <Suspense fallback={<HomeSkeleton />}>
          <OfflineHome />
        </Suspense>
      ) : (
        <OnlineHome />
      )}
      <Celebrations />
    </>
  )
}

const MAX_WAIT_MS = 3000

function OnlineHome() {
  const reading = useQuery(continueReadingQuery)
  const started = useQuery(continueSeriesQuery)
  const series = useInfiniteQuery({ ...mostUsedQuery('series'), retry: false })
  const newest = useQuery(newestQuery)
  const saved = useSavedIds(useCurrentUser().data?.id)
  const today = useAchievements()
  const isLate = useIsLate()

  const current = reading.data?.items ?? []
  const newBooks = newest.data?.items ?? []
  // Belum membaca apa pun, dan tidak ada seri yang menunggu dilanjutkan.
  const mayBeNew = reading.data?.items.length === 0
  const suggested =
    mayBeNew && started.data?.items.length === 0
      ? newBooks.find(({ progress }) => (progress?.status ?? 'unread') === 'unread')
      : undefined
  const hero = current[0] ?? suggested

  const all = [reading, started, series, newest]
  if (newest.data?.items.length === 0 && current.length === 0) return <EmptyLibrary />
  if (all.every(isFailed)) {
    return (
      <LoadFailed
        title="Beranda gagal dimuat"
        error={newest.error ?? networkError()}
        isFetching={all.some(({ isFetching }) => isFetching)}
        onRetry={() => [...all, today].forEach(({ refetch }) => void refetch())}
      />
    )
  }

  const seriesItems = (series.data?.pages[0]?.items ?? []).filter(isSeries)
  const added = newBooks.filter(({ id }) => id !== suggested?.id).slice(0, NEWEST_SHOWN)
  const failed = (query: { isFetching: boolean; refetch: () => Promise<unknown> }, text: string) => (
    <SectionFailed
      text={text}
      isFetching={query.isFetching}
      onRetry={() => void query.refetch()}
    />
  )
  const readingPart: Part = {
    name: 'reading',
    isReady: isSettled(reading) && (!mayBeNew || (isSettled(started) && isSettled(newest))),
    skeleton: <HeroSkeleton />,
    title: suggested ? 'Mulai membaca' : 'Lanjutkan membaca',
    link: current.length > READING_SHOWN && {
      to: recentlyReadPath,
      label: 'buku yang terakhir dibaca di Katalog',
    },
    content: isFailed(reading)
      ? failed(reading, 'Bacaan Anda gagal dimuat.')
      : hero && (
          <>
            <Hero book={hero} isSaved={saved.has(hero.id)} />
            {current.slice(1, READING_SHOWN).map((book) => (
              <SmallBook key={book.id} book={book} isSaved={saved.has(book.id)} />
            ))}
          </>
        ),
  }
  const startedPart: Part = {
    name: 'started',
    isReady: isSettled(started),
    skeleton: <RowSkeleton />,
    title: 'Lanjutkan seri',
    content: isFailed(started)
      ? failed(started, 'Seri Anda gagal dimuat.')
      : started.data?.items[0] && <NextInSeries series={started.data.items} />,
  }
  const todayPart: Part = {
    name: 'today',
    isReady: isSettled(today),
    skeleton: <TodaySkeleton />,
    content: today.data ? (
      <TodayCard data={today.data} book={current[0]} />
    ) : (
      today.data !== null && (
        <div className="rounded-2xl border bg-card px-4 py-2">
          {failed(today, 'Pencapaian gagal dimuat.')}
        </div>
      )
    ),
  }
  // Tidak sedang membaca apa pun: seri berikutnya yang di atas, di sebelah kartunya.
  const isIdle = readingPart.isReady && !readingPart.content
  const top = isIdle ? [startedPart, todayPart] : [readingPart, todayPart]
  const rest: Part[] = [
    ...(isIdle ? [] : [startedPart]),
    {
      name: 'series',
      isReady: isSettled(series),
      skeleton: <GridSkeleton kind="series" />,
      title: 'Seri buku',
      link: (seriesItems.length > SERIES_SHOWN_NARROW || series.hasNextPage) && {
        to: catalogPath,
        label: 'seri di Katalog',
      },
      content: isFailed(series)
        ? failed(series, 'Seri gagal dimuat.')
        : seriesItems[0] && <SeriesShelf series={seriesItems} />,
    },
    {
      name: 'newest',
      isReady: isSettled(newest),
      skeleton: <GridSkeleton kind="books" />,
      title: 'Baru ditambahkan',
      link: !isFailed(newest) && { to: catalogPath, label: 'buku terbaru di Katalog' },
      content: isFailed(newest)
        ? failed(newest, 'Buku terbaru gagal dimuat.')
        : added[0] && <Newest books={added} saved={saved} />,
    },
  ]
  return <Parts top={top} rest={rest} isLate={isLate} />
}

interface Part extends Partial<Pick<ComponentProps<typeof Section>, 'title' | 'link'>> {
  name: string
  isReady: boolean
  skeleton: ReactNode
  /** Kosong bila bagian ini tidak berisi. */
  content: ReactNode
}

/**
 * Tampil berurutan dari atas: yang sudah tampil tidak pernah bergeser karena bagian di atasnya baru
 * berisi, atau ternyata kosong. Bila ada yang sangat lambat, sisanya tidak menunggunya lagi.
 * `top`: buku dan kartu hari ini, yang bersebelahan di layar lebar.
 */
function Parts({ top, rest, isLate }: { top: Part[]; rest: Part[]; isLate: boolean }) {
  const firstPending = [...top, ...rest].findIndex(({ isReady }) => !isReady)
  const isDone = firstPending === -1
  const show = ({ isReady, skeleton, content, title, link }: Part, index: number) => {
    if (!isReady || !(isDone || isLate || index < firstPending)) return skeleton
    if (!content) return null
    if (!title) return <TodaySection>{content}</TodaySection>
    return (
      <Section title={title} link={link}>
        {content}
      </Section>
    )
  }
  return (
    <>
      <p role="status" className="sr-only">
        {!isDone && 'Memuat beranda…'}
      </p>
      <div>
        <Top lead={show(top[0]!, 0)} today={show(top[1]!, 1)} />
        {rest.map((part, index) => (
          <Fragment key={part.name}>{show(part, top.length + index)}</Fragment>
        ))}
      </div>
    </>
  )
}

function useIsLate() {
  const [isLate, setIsLate] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setIsLate(true), MAX_WAIT_MS)
    return () => clearTimeout(timer)
  }, [])
  return isLate
}

interface Query {
  data: unknown
  errorUpdateCount: number
}

/** Juga selama dicoba lagi: pesannya tetap di tempatnya sampai isinya datang. */
const isFailed = ({ data, errorUpdateCount }: Query) => data === undefined && errorUpdateCount > 0
const isSettled = (query: Query) => query.data !== undefined || isFailed(query)

/** Buku lain yang sedang dibaca: langsung ke reader. */
const SmallBook = ({ book, isSaved }: { book: Book; isSaved: boolean }) => (
  <Link
    to={readerPath(book.id)}
    state={fromHome}
    className="group mt-5 flex items-center gap-4 rounded-lg outline-offset-4"
  >
    <BookCover book={book} eager className="w-10 shrink-0 rounded-sm" />
    <span className="min-w-0 flex-1">
      {/* Tandanya di luar yang dipotong: Safari di iPhone ikut memotong bawahnya. */}
      <span className="flex items-center gap-1.75 overflow-x-clip">
        {book.is_private && <PrivateMark />}{' '}
        <span className="line-clamp-1 font-medium break-all group-hover:underline">{book.title}</span>
      </span>
      <span className="mt-1.5 flex items-center gap-3">
        {book.progress && <PercentBar progress={book.progress} className="min-w-0 flex-1" />}
        {isSaved && <OfflineMark />}
      </span>
    </span>
  </Link>
)

const STARTED_SHOWN = 4

function NextInSeries({ series }: { series: StartedSeries[] }) {
  const [isOpen, setIsOpen] = useState(false)
  return (
    <>
      <ul className="grid gap-5 md:grid-cols-2 md:gap-x-10">
        {series.slice(0, isOpen ? undefined : STARTED_SHOWN).map((item) => (
          <li key={item.name} className="min-w-0">
            <SeriesRow series={item} />
          </li>
        ))}
      </ul>
      {series.length > STARTED_SHOWN && (
        <Button
          variant="link"
          className="mt-2 px-0 dense:px-0"
          aria-expanded={isOpen}
          onClick={() => setIsOpen(!isOpen)}
        >
          {isOpen ? 'Lebih sedikit' : 'Lihat semua'} <span className="sr-only">seri</span>
        </Button>
      )}
    </>
  )
}

const SeriesRow = ({ series }: { series: StartedSeries }) => {
  const book = series.next_book
  return (
    <div className="flex items-center gap-4">
      <BookCover book={book} className="w-16 shrink-0 rounded-sm" />
      {/* Dengan huruf besar di layar sempit, tombolnya turun ke bawah tulisannya. */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-3">
        <div className="min-w-0 flex-[1_1_7rem]">
          <h3 className="relative leading-snug font-semibold break-words">
            <Link
              to={bookPath(book.id)}
              state={fromHome}
              className="line-clamp-2 after:absolute after:inset-x-0 after:-inset-y-3 hover:underline"
            >
              {book.title}
            </Link>
          </h3>
          <p className="mt-0.5 line-clamp-1 text-sm break-all text-muted-foreground">
            {`${series.name} ${seriesNumber(book)}`.trim()}
          </p>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {series.finished_count} dari {series.book_count} buku selesai
          </p>
          {book.is_private && <PrivateMark className="mt-1.5" />}
        </div>
        <Button asChild variant="secondary" className="rounded-full">
          <Link to={readerPath(book.id)} state={fromHome} aria-label={`Mulai ${book.title}`}>
            Mulai
          </Link>
        </Button>
      </div>
    </div>
  )
}

/** Menggulir ke samping di ponsel sampai ke tepi layar, dengan ruang untuk garis fokus dan bayangan; grid biasa di layar lebar. */
const SCROLLER =
  'relative -mx-4 -mt-2 -mb-5 flex snap-x scroll-px-4 overflow-x-auto px-4 pt-2 pb-5 [scrollbar-width:none] md:mx-0 md:mt-0 md:mb-0 md:grid md:overflow-visible md:px-0 md:pt-0 md:pb-0'

/** Dua baris penuh, dengan tiga maupun empat kolom. */
const SERIES_SHOWN = 8
const SERIES_SHOWN_NARROW = 6

/** Querynya milik semua filter katalog, dan hanya seri yang membawa buku pertamanya. */
const isSeries = (item: object): item is Series => 'first_books' in item

const SeriesShelf = ({ series }: { series: Series[] }) => (
  <ul className={cn(SCROLLER, 'gap-6 md:grid-cols-3 md:gap-8 xl:grid-cols-4')}>
    {series.slice(0, SERIES_SHOWN).map((item, index) => (
      <li
        key={item.name}
        className={cn(
          'w-40 shrink-0 snap-start md:w-auto md:min-w-0',
          index >= SERIES_SHOWN_NARROW && 'md:max-xl:hidden',
        )}
      >
        <Link
          to={catalogWith('series', item.name)}
          className="group block rounded-md outline-offset-4"
        >
          <Stack books={item.first_books} />
          <span className="mt-3 line-clamp-1 text-sm font-semibold break-all group-hover:underline">
            {item.name}
          </span>{' '}
          <span className="mt-0.5 block text-[0.8125rem] text-muted-foreground">
            {item.book_count} buku
            {item.finished_count > 0 && `, ${item.finished_count} selesai`}
          </span>
        </Link>
      </li>
    ))}
  </ul>
)

const STACK = [
  'left-0 z-2 w-24',
  'left-11 z-1 w-21 group-hover:translate-x-1',
  'left-22 w-18 group-hover:translate-x-2',
]

/** Buku pertama di depan, dua berikutnya mengintip di belakangnya. */
const Stack = ({ books }: { books: Series['first_books'] }) => (
  <span className="relative block h-36 w-40">
    {books.map((book, index) => (
      <span
        key={book.id}
        className={cn(
          'absolute bottom-0 transition-transform duration-200 motion-reduce:transform-none',
          STACK[index],
        )}
      >
        <BookCover book={book} />
      </span>
    ))}
  </span>
)

const Newest = ({ books, saved }: { books: Book[]; saved: ReadonlySet<number> }) => (
  <ul className={cn(SCROLLER, 'gap-5 md:grid-cols-6 md:gap-7')}>
    {books.map((book) => (
      <li key={book.id} className="w-28 shrink-0 snap-start md:w-auto md:min-w-0">
        <Link
          to={bookPath(book.id)}
          state={fromHome}
          className="group block rounded-md outline-offset-4"
        >
          <span
            className="group/cover relative block"
            data-marked={saved.has(book.id) ? '' : undefined}
          >
            <BookCover
              book={book}
              className="transition-transform duration-200 group-hover:-translate-y-1 motion-reduce:transform-none"
            />
            {saved.has(book.id) && <OfflineMark className="absolute bottom-2 left-2 z-1" />}
          </span>
          <span className="mt-2.5 line-clamp-2 text-sm leading-snug font-semibold break-words">
            {book.title}
          </span>
          <span className="mt-0.5 line-clamp-1 text-[0.8125rem] break-all text-muted-foreground">
            {book.authors.join(', ')}
          </span>{' '}
          {book.is_private && <PrivateMark className="mt-1.5" />}
        </Link>
      </li>
    ))}
  </ul>
)
