import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { BookCover } from '@/components/BookCover'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { shownPercent, type Book } from '@/features/book/book'
import { BookItems } from '@/features/catalog/BookItems'
import { OfflineMark } from '@/features/offline/OfflineMark'
import { usePageTitle } from '@/lib/use-page-title'
import { cn } from '@/lib/utils'
import { BookFinished, GoalReached } from './Celebration'
import {
  AFTER_CURRENT,
  BOOKS,
  byId,
  CURRENT,
  currentAt,
  FIRST_BADGE,
  NEW_READER,
  newest,
  NEXT_IN_SERIES,
  OTHER,
  paths,
  READING,
  SAVED,
  seriesOf,
  UNREAD,
  type Reading,
  type Series,
} from './data'
import { GoalRing, H2, Streak, TodayCard, Week } from './parts'

const DONE: Reading = { ...READING, pages: 20 }

/**
 * `?arah=2`: susunan pembanding. `?keadaan=`: `baru` (belum membaca apa pun), `target` (perayaan
 * target), `tercapai` (setelah perayaannya ditutup), `selesai` (buku selesai), atau `offline`.
 */
export function Component() {
  usePageTitle('Beranda')
  const [search] = useSearchParams()
  const state = search.get('keadaan')
  return (
    <>
      <h1 className="sr-only">Beranda</h1>
      {search.get('arah') === '2' ? (
        <GoalFirst />
      ) : state === 'baru' ? (
        <NewReader />
      ) : state === 'offline' ? (
        <OfflineHome />
      ) : (
        <BookFirst key={state} state={state} />
      )}
    </>
  )
}

/** Arah 1: buku dulu. */
function BookFirst({ state }: { state: string | null }) {
  const [open, setOpen] = useState(true)
  const finished = state === 'selesai'
  const reading = state ? DONE : READING
  const book = finished ? OTHER : state ? currentAt(94) : CURRENT
  return (
    <>
      <Top
        hero={
          <section aria-labelledby="lanjutkan">
            <h2 id="lanjutkan" className={cn(H2, 'mb-4')}>
              Lanjutkan membaca
            </h2>
            <Hero book={book} action="Lanjutkan" />
            {!finished && <SmallBook book={OTHER} />}
          </section>
        }
        today={<TodayCard reading={reading} book={book} />}
      />
      <NextInSeries books={finished ? [AFTER_CURRENT, NEXT_IN_SERIES] : [NEXT_IN_SERIES]} />
      <SeriesShelf series={seriesOf(BOOKS)} />
      <Newest books={newest(BOOKS)} />
      {state === 'target' && (
        <GoalReached open={open} onClose={() => setOpen(false)} reading={reading} book={book} />
      )}
      {finished && (
        <BookFinished
          open={open}
          onClose={() => setOpen(false)}
          book={currentAt(CURRENT.page_count)}
          next={AFTER_CURRENT}
        />
      )}
    </>
  )
}

function NewReader() {
  return (
    <>
      <Top
        hero={
          <section aria-labelledby="mulai">
            <h2 id="mulai" className={cn(H2, 'mb-4')}>
              Mulai membaca
            </h2>
            <Hero book={byId(11, UNREAD)} action="Mulai membaca" />
          </section>
        }
        today={<TodayCard reading={NEW_READER} badge={FIRST_BADGE} />}
      />
      <SeriesShelf series={seriesOf(UNREAD)} />
      <Newest books={newest(UNREAD).slice(1)} />
    </>
  )
}

function OfflineHome() {
  return (
    <>
      <Top
        hero={
          <section aria-labelledby="lanjutkan">
            <h2 id="lanjutkan" className={cn(H2, 'mb-4')}>
              Lanjutkan membaca
            </h2>
            <Hero book={CURRENT} action="Lanjutkan" offline />
          </section>
        }
        today={
          <TodayCard
            reading={READING}
            hint={`${READING.goal - READING.pages} lagi. Bacaan offline tetap dihitung.`}
          />
        }
      />
      <Section
        id="buku-offline"
        title="Buku offline"
        description="Seri dan buku baru muncul lagi begitu tersambung."
      >
        <BookItems books={SAVED.map((id) => byId(id))} view="grid" menu={false} />
      </Section>
    </>
  )
}

const Top = ({ hero, today }: { hero: React.ReactNode; today: React.ReactNode }) => (
  <div className="grid gap-x-10 gap-y-7 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
    {hero}
    {today}
  </div>
)

/** Sampul dan judul membuka halaman bukunya, tombolnya langsung ke reader. */
function Hero({ book, action, offline }: { book: Book; action: string; offline?: boolean }) {
  return (
    <div className="flex items-stretch gap-5 md:gap-7">
      <Link
        to={paths.reader}
        tabIndex={-1}
        aria-hidden
        className="group/cover relative shrink-0 self-start"
        data-marked={offline ? '' : undefined}
      >
        <BookCover book={book} eager className="w-28 md:w-44" />
        {offline && <OfflineMark className="absolute bottom-2 left-2 z-1" />}
      </Link>
      <div className="flex min-w-0 flex-1 flex-col">
        <h3 className="text-lg leading-snug font-semibold break-words md:text-2xl">
          <Link to={paths.reader} className="line-clamp-3 hover:underline">
            {book.title}
          </Link>
        </h3>
        <p className="mt-1 line-clamp-1 text-sm text-muted-foreground md:text-base">
          {book.series ? `${book.series} #${book.series_index}` : book.authors.join(', ')}
        </p>
        <div className="mt-auto pt-3">
          {book.progress ? (
            <>
              <PercentBar book={book} />
              <p className="mt-1 text-sm text-muted-foreground max-[22rem]:hidden">
                Halaman {book.progress.page} dari {book.page_count}
              </p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{book.page_count} halaman</p>
          )}
          <Button asChild className="mt-3 w-full rounded-full md:w-auto md:px-8 dense:h-11 dense:px-8">
            <Link to={paths.reader}>{action}</Link>
          </Button>
        </div>
      </div>
    </div>
  )
}

const PercentBar = ({ book, className }: { book: Book; className?: string }) => (
  <span className={cn('flex items-center gap-3 text-sm', className)}>
    <Progress
      value={shownPercent(book.progress!)}
      aria-label="Progres baca"
      className="h-1 max-w-72"
    />
    <span className="font-medium tabular-nums">{shownPercent(book.progress!)}%</span>
  </span>
)

/** Buku lain yang sedang dibaca, seperti di katalog sekarang. */
const SmallBook = ({ book }: { book: Book }) => (
  <Link
    to={paths.reader}
    className="group mt-5 flex items-center gap-4 rounded-lg outline-offset-4"
  >
    <BookCover book={book} eager className="w-10 rounded-sm" />
    <span className="min-w-0 flex-1">
      <span className="line-clamp-1 font-medium break-all group-hover:underline">{book.title}</span>
      <PercentBar book={book} className="mt-1.5" />
    </span>
  </Link>
)

function Section({
  id,
  title,
  description,
  link,
  children,
}: {
  id: string
  title: string
  description?: string
  link?: { to: string; label: string }
  children: React.ReactNode
}) {
  return (
    <section aria-labelledby={id} className="mt-10 md:mt-14">
      <div className="mb-4 flex min-h-7 items-baseline justify-between gap-4">
        <div>
          <h2 id={id} className={H2}>
            {title}
          </h2>
          {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
        </div>
        {link && (
          <Link
            to={link.to}
            className="relative shrink-0 text-sm font-medium text-primary after:absolute after:-inset-x-2 after:-inset-y-3 hover:underline"
          >
            Lihat semua <span className="sr-only">{link.label}</span>
          </Link>
        )}
      </div>
      {children}
    </section>
  )
}

const finishedLabel = (book: Book) => {
  const { books, finished } = seriesOf(BOOKS).find(({ name }) => name === book.series)!
  // Buku yang baru selesai di keadaan `selesai` belum tercatat di data contoh.
  const done = book === AFTER_CURRENT ? finished + 1 : finished
  return `${done} dari ${books.length} buku selesai`
}

const NextInSeries = ({ books }: { books: Book[] }) => (
  <Section id="lanjutkan-seri" title="Lanjutkan seri">
    <ul className="grid gap-5 md:grid-cols-2 md:gap-x-10">
      {books.map((book) => (
        <li key={book.id}>
          <SeriesRow book={book} />
        </li>
      ))}
    </ul>
  </Section>
)

const SeriesRow = ({ book }: { book: Book }) => (
  <div className="flex items-center gap-4">
    <BookCover book={book} className="w-16 shrink-0 rounded-sm" />
    <div className="min-w-0 flex-1">
      <h3 className="line-clamp-2 leading-snug font-semibold">{book.title}</h3>
      <p className="mt-0.5 line-clamp-1 text-sm text-muted-foreground">
        {book.series} #{book.series_index}
      </p>
      <p className="mt-0.5 text-sm text-muted-foreground">{finishedLabel(book)}</p>
    </div>
    <Button asChild variant="secondary" className="rounded-full">
      <Link to={paths.reader} aria-label={`Mulai ${book.title}`}>
        Mulai
      </Link>
    </Button>
  </div>
)

/** Menggulir ke samping di ponsel sampai ke tepi layar; grid biasa di layar lebar. */
const SCROLLER =
  '-mx-4 flex snap-x scroll-px-4 overflow-x-auto px-4 pb-5 -mb-5 [scrollbar-width:none] md:mx-0 md:grid md:overflow-visible md:px-0'

const SeriesShelf = ({ series }: { series: Series[] }) => (
  <Section id="seri" title="Seri buku">
    <ul className={cn(SCROLLER, 'gap-6 md:grid-cols-3 md:gap-8 xl:grid-cols-4')}>
      {series.map((item) => (
        <li key={item.name} className="w-40 shrink-0 snap-start md:w-auto">
          <Link
            to={paths.series(item.name)}
            className="group block rounded-md outline-offset-4"
          >
            <Stack books={item.books} />
            <span className="mt-3 line-clamp-1 text-sm font-semibold group-hover:underline">
              {item.name}
            </span>
            <span className="mt-0.5 block text-[0.8125rem] text-muted-foreground">
              {seriesCount(item)}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  </Section>
)

const seriesCount = ({ books, finished }: Series) =>
  `${books.length} buku${finished ? `, ${finished} selesai` : ''}`

/** Buku pertama di depan, dua berikutnya mengintip di belakangnya. */
const Stack = ({ books }: { books: Book[] }) => (
  <span className="relative block h-36 w-40">
    {books.slice(0, 3).map((book, index) => (
      <span
        key={book.id}
        className={cn(
          'absolute bottom-0 transition-transform duration-200 motion-reduce:transform-none',
          ['left-0 z-2 w-24', 'left-11 z-1 w-21 group-hover:translate-x-1', 'left-22 w-18 group-hover:translate-x-2'][index],
        )}
      >
        <BookCover book={book} />
      </span>
    ))}
  </span>
)

const Newest = ({ books }: { books: Book[] }) => (
  <Section
    id="baru"
    title="Baru ditambahkan"
    link={{ to: paths.catalog, label: 'buku terbaru di Katalog' }}
  >
    <ul className={cn(SCROLLER, 'gap-5 md:grid-cols-6 md:gap-7')}>
      {books.map((book) => (
        <li key={book.id} className="w-28 shrink-0 snap-start md:w-auto">
          <Link to={paths.reader} className="group block rounded-md outline-offset-4">
            <BookCover
              book={book}
              className="transition-transform duration-200 group-hover:-translate-y-1 motion-reduce:transform-none"
            />
            <span className="mt-2.5 line-clamp-2 text-sm leading-snug font-semibold">
              {book.title}
            </span>
            <span className="mt-0.5 line-clamp-1 text-[0.8125rem] text-muted-foreground">
              {book.authors.join(', ')}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  </Section>
)

/** Arah 2: target dulu. Buku menjadi cara mencapainya, dan semua bagian berupa daftar. */
function GoalFirst() {
  return (
    <div className="mx-auto max-w-2xl">
      <section aria-labelledby="target">
        <h2 id="target" className="sr-only">
          Target hari ini
        </h2>
        <Week reading={READING} />
        <Link
          to={paths.achievements}
          className="mx-auto mt-6 grid w-fit justify-items-center rounded-2xl"
        >
          <GoalRing big reading={READING} className="size-44" />
          <Streak reading={READING} className="mt-4 [&>:last-child]:ml-1" />
        </Link>
        <div className="mt-6 flex items-center gap-4">
          <BookCover book={CURRENT} eager className="w-14 shrink-0 rounded-sm" />
          <div className="min-w-0 flex-1">
            <h3 className="line-clamp-1 font-semibold">{CURRENT.title}</h3>
            <p className="text-sm text-muted-foreground">
              8 lagi, sampai halaman 94 di buku ini.
            </p>
            <PercentBar book={CURRENT} className="mt-1.5" />
          </div>
        </div>
        <Button asChild size="lg" className="mt-4 w-full rounded-full">
          <Link to={paths.reader}>Lanjutkan membaca</Link>
        </Button>
      </section>
      <NextInSeries books={[NEXT_IN_SERIES]} />
      <Section id="seri" title="Seri buku">
        <ul className="-my-3 divide-y">
          {seriesOf(BOOKS).map((item) => (
            <li key={item.name}>
              <Link to={paths.series(item.name)} className="group flex items-center gap-4 py-3">
                <BookCover book={item.books[0]!} className="w-12 shrink-0 rounded-sm" />
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold group-hover:underline">{item.name}</span>
                  <span className="text-sm text-muted-foreground">{seriesCount(item)}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </Section>
      <Newest books={newest(BOOKS)} />
    </div>
  )
}
