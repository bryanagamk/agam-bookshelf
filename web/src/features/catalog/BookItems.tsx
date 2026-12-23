import { Check } from 'lucide-react'
import { Link } from 'react-router'
import { BookCover } from '@/components/BookCover'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { bookPath, shownPercent, type Book } from '@/features/book/book'
import { fromApp } from '@/lib/came-from-app'
import { cn } from '@/lib/utils'
import type { CatalogView } from './catalog-view'

const GRID =
  'grid grid-cols-2 gap-x-5 gap-y-7 min-[26rem]:gap-x-6 sm:grid-cols-3 sm:gap-x-7 lg:grid-cols-4 xl:grid-cols-5 xl:gap-x-8 xl:gap-y-10'
/** Kira-kira yang muat di layar pertama. */
const EAGER = 6

export function BookItems({ books, view }: { books: Book[]; view: CatalogView }) {
  const Item = view === 'list' ? Row : Card
  return (
    <ul aria-label="Buku" className={view === 'list' ? '-my-3 divide-y' : GRID}>
      {books.map((book, index) => (
        <Item key={book.id} book={book} eager={index < EAGER} />
      ))}
    </ul>
  )
}

interface ItemProps {
  book: Book
  eager: boolean
}

function Card({ book, eager }: ItemProps) {
  return (
    <li className="min-w-0">
      <Link
        to={bookPath(book.id)}
        state={fromApp}
        className="group block rounded-md outline-offset-4"
      >
        <span className="relative block">
          <BookCover
            book={book}
            eager={eager}
            className="transition-transform duration-200 group-hover:-translate-y-1 motion-reduce:transform-none"
          />
          {book.progress?.status === 'finished' && (
            <Finished className="absolute right-2 bottom-2 z-1 shadow-sm" />
          )}
        </span>
        {book.progress?.status === 'reading' && (
          <Progress
            value={shownPercent(book.progress)}
            aria-label="Progres baca"
            className="mt-2.5 h-1"
          />
        )}
        <span className="mt-2.5 line-clamp-2 text-sm leading-snug font-semibold break-words">
          {book.title}
        </span>
        <span className="mt-0.5 line-clamp-1 text-[0.8125rem] break-all text-muted-foreground">
          {book.authors.join(', ')}
        </span>
      </Link>
    </li>
  )
}

function Row({ book, eager }: ItemProps) {
  const details = [
    book.series && [book.series, book.series_index].filter((part) => part !== null).join(' #'),
    book.published_year,
    `${book.page_count} halaman`,
  ].filter(Boolean)
  return (
    <li>
      <Link
        to={bookPath(book.id)}
        state={fromApp}
        className="group flex items-center gap-4 rounded-md py-3"
      >
        <BookCover book={book} eager={eager} className="w-12 shrink-0 rounded-sm" />
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 leading-snug font-semibold break-words group-hover:underline">
            {book.title}
          </span>
          <span className="line-clamp-1 text-sm break-all text-muted-foreground">
            {book.authors.join(', ')}
          </span>
          <span className="mt-0.5 line-clamp-1 text-[0.8125rem] break-all text-muted-foreground">
            {details.join(' · ')}
          </span>
        </span>
        {book.progress?.status === 'finished' && <Finished />}
        {book.progress?.status === 'reading' && (
          <span className="flex shrink-0 items-center gap-3 text-sm font-medium tabular-nums">
            <Progress
              value={shownPercent(book.progress)}
              aria-label="Progres baca"
              className="h-1 w-32 max-md:hidden"
            />
            {shownPercent(book.progress)}%
          </span>
        )}
      </Link>
    </li>
  )
}

function Finished({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'grid size-6 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground',
        className,
      )}
    >
      <Check aria-hidden className="size-4" strokeWidth={3} />
      <span className="sr-only">Selesai dibaca</span>
    </span>
  )
}

export function BookItemsSkeleton({ view, count = 10 }: { view: CatalogView; count?: number }) {
  const items = Array.from({ length: count }, (_, index) => index)
  if (view === 'list') {
    return (
      <div className="-my-3 divide-y">
        {items.map((index) => (
          <div key={index} className="flex items-center gap-4 py-3">
            <Skeleton className="aspect-2/3 w-12 rounded-sm" />
            <div className="flex-1">
              <Skeleton className="h-4 w-3/5 max-w-72" />
              <Skeleton className="mt-2 h-3 w-2/5 max-w-44" />
            </div>
          </div>
        ))}
      </div>
    )
  }
  return (
    <div className={GRID}>
      {items.map((index) => (
        <div key={index}>
          <Skeleton className="aspect-2/3 rounded-md" />
          <Skeleton className="mt-3 h-4 w-4/5" />
          <Skeleton className="mt-2 h-3 w-1/2" />
        </div>
      ))}
    </div>
  )
}
