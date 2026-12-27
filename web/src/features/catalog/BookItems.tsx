import { Check, CloudCheck, Ellipsis } from 'lucide-react'
import { Link } from 'react-router'
import { BookCover } from '@/components/BookCover'
import { PrivateMark } from '@/components/PrivateMark'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { useCurrentUser } from '@/features/auth/current-user'
import { bookPath, shownPercent, type Book } from '@/features/book/book'
import { useSavedIds } from '@/features/offline/saved'
import type { Shelf } from '@/features/shelves/queries'
import { ShelfMenu } from '@/features/shelves/ShelfMenu'
import { fromApp } from '@/lib/came-from-app'
import { cn } from '@/lib/utils'
import type { CatalogView } from './catalog-view'

/** Kolom kelima bergantung pada ruangnya, bukan layarnya: di samping grid bisa ada panel filter. */
const GRID =
  'grid grid-cols-2 gap-x-5 gap-y-7 min-[26rem]:gap-x-6 sm:grid-cols-3 sm:gap-x-7 lg:grid-cols-4 xl:gap-y-10 @min-[56rem]:grid-cols-5 @min-[56rem]:gap-x-8'
/** Kira-kira yang muat di layar pertama. */
const EAGER = 6

export function BookItems({
  books,
  view,
  shelf,
  linkState = fromApp,
  offline = false,
}: {
  books: Book[]
  view: CatalogView
  shelf?: Shelf
  /** `state` tautan ke buku; menentukan tulisan tombol kembali di sana. */
  linkState?: object
  /** Semuanya tersimpan di perangkat, dan raknya butuh internet. */
  offline?: boolean
}) {
  const saved = useSavedIds(useCurrentUser().data?.id)
  const Item = view === 'list' ? Row : Card
  return (
    <div className="@container">
      <ul aria-label="Buku" className={view === 'list' ? '-my-3 divide-y' : GRID}>
        {books.map((book, index) => (
          <Item
            key={book.id}
            book={book}
            eager={index < EAGER}
            shelf={shelf}
            linkState={linkState}
            saved={!offline && saved.has(book.id)}
            menu={!offline}
          />
        ))}
      </ul>
    </div>
  )
}

interface ItemProps {
  book: Book
  eager: boolean
  shelf?: Shelf
  linkState: object
  /** Tersimpan di perangkat ini. */
  saved: boolean
  menu: boolean
}

function Card({ book, eager, shelf, linkState, saved, menu }: ItemProps) {
  const isReading = book.progress?.status === 'reading'
  return (
    <li className="group/item @container relative min-w-0">
      <Link
        to={bookPath(book.id)}
        state={linkState}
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
          {saved && <Saved className="absolute bottom-2 left-2 z-1 shadow-sm" />}
        </span>
        {book.progress?.status === 'reading' && (
          <Progress
            value={shownPercent(book.progress)}
            aria-label="Progres baca"
            className="mt-2.5 h-1"
          />
        )}
        <span className="mt-2.5 line-clamp-2 pr-9 text-sm leading-snug font-semibold break-words">
          {book.title}
        </span>
        <span className="mt-0.5 line-clamp-1 pr-9 text-[0.8125rem] break-all text-muted-foreground">
          {book.authors.join(', ')}
        </span>
        {/* Spasinya untuk pembaca layar, yang membaca tautan ini sebagai satu kalimat. */}{' '}
        {book.is_private && <PrivateMark className="mt-1.5" />}
      </Link>
      {/* Sejajar judul: di bawah sampul (2:3) dan garis progresnya. */}
      {menu && (
        <div
          className={cn(
            'absolute -right-2',
            isReading ? 'top-[calc(150cqw+0.75rem)]' : 'top-[calc(150cqw-0.125rem)]',
          )}
        >
          <CardMenu book={book} shelf={shelf} />
        </div>
      )}
    </li>
  )
}

function Row({ book, eager, shelf, linkState, saved, menu }: ItemProps) {
  const details = [
    book.series && [book.series, book.series_index].filter((part) => part !== null).join(' #'),
    book.published_year,
    `${book.page_count} halaman`,
  ].filter(Boolean)
  return (
    <li className="group/item flex items-center gap-1">
      <Link
        to={bookPath(book.id)}
        state={linkState}
        className="group flex min-w-0 flex-1 items-center gap-4 rounded-md py-3"
      >
        <BookCover book={book} eager={eager} className="w-12 shrink-0 rounded-sm" />
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 leading-snug font-semibold break-words group-hover:underline">
            {book.title}
          </span>
          <span className="line-clamp-1 text-sm break-all text-muted-foreground">
            {book.is_private && <PrivateMark className="mr-1 align-top" />}{' '}
            {book.authors.join(', ')}
          </span>
          <span className="mt-0.5 line-clamp-1 text-[0.8125rem] break-all text-muted-foreground">
            {details.join(' · ')}
          </span>
        </span>
        {saved && <Saved />}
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
      {menu && <CardMenu book={book} shelf={shelf} />}
    </li>
  )
}

/** Dengan mouse baru terlihat saat bukunya ditunjuk; di layar sentuh selalu terlihat. */
const CardMenu = ({ book, shelf }: { book: Book; shelf?: Shelf }) => (
  <ShelfMenu book={book} shelf={shelf}>
    <Button
      variant="ghost"
      size="icon"
      className="rounded-full text-muted-foreground transition-opacity dense:not-group-hover/item:not-focus-visible:not-data-[state=open]:opacity-0"
      aria-label={`Simpan “${book.title}” ke rak`}
    >
      <Ellipsis aria-hidden />
    </Button>
  </ShelfMenu>
)

function Saved({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'grid size-6 shrink-0 place-items-center rounded-full bg-secondary text-secondary-foreground',
        className,
      )}
    >
      <CloudCheck aria-hidden className="size-4" />
      <span className="sr-only">Tersimpan offline</span>
    </span>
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
    <div className="@container">
      <div className={GRID}>
        {items.map((index) => (
          <div key={index}>
            <Skeleton className="aspect-2/3 rounded-md" />
            <Skeleton className="mt-3 h-4 w-4/5" />
            <Skeleton className="mt-2 h-3 w-1/2" />
          </div>
        ))}
      </div>
    </div>
  )
}
