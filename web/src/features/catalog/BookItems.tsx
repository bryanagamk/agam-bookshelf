import { Check, Ellipsis } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { BookCover } from '@/components/BookCover'
import { PrivateMark } from '@/components/PrivateMark'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { useCurrentUser } from '@/features/auth/current-user'
import { bookPath, seriesNumber, shownPercent, type Book } from '@/features/book/book'
import { OfflineMark } from '@/features/offline/OfflineMark'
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
/** Dengan mouse baru terlihat saat bukunya ditunjuk; di layar sentuh selalu terlihat. */
export const CARD_MENU_BUTTON =
  'rounded-full text-muted-foreground transition-opacity dense:not-group-hover/item:not-focus-visible:not-data-[state=open]:opacity-0'

/** `true`: menu rak. Atau menu lain untuk buku itu. */
export type BookMenu = boolean | ((book: Book) => ReactNode)

export function BookItems({
  books,
  view,
  shelf,
  linkState = fromApp,
  menu = true,
  markOf,
  series,
}: {
  books: Book[]
  view: CatalogView
  shelf?: Shelf
  /** `state` tautan ke buku; menentukan tulisan tombol kembali di sana. */
  linkState?: object
  /** Menu di tiap buku; butuh internet. */
  menu?: BookMenu
  /** Pengganti tanda offline yang biasa. */
  markOf?: (book: Book) => ReactNode
  /** Seri yang sedang dibuka: bukunya diberi nomor. */
  series?: string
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
            mark={markOf ? markOf(book) : saved.has(book.id) && <OfflineMark />}
            menu={menu}
            series={series}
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
  /** Tersimpan di perangkat ini, atau sedang disimpan. */
  mark: ReactNode
  menu: BookMenu
  series?: string
}

function Card({ book, eager, shelf, linkState, mark, menu, series }: ItemProps) {
  const isReading = book.progress?.status === 'reading'
  return (
    <li className="group/item @container relative min-w-0">
      <Link
        to={bookPath(book.id)}
        state={linkState}
        className="group block rounded-md outline-offset-4"
      >
        <span className="group/cover relative block" data-marked={mark ? '' : undefined}>
          <BookCover
            book={book}
            eager={eager}
            className="transition-transform duration-200 group-hover:-translate-y-1 motion-reduce:transform-none"
          />
          {book.progress?.status === 'finished' && (
            <Finished className="absolute right-2 bottom-2 z-1 shadow-sm" />
          )}
          {/* Setinggi tanda selesai di seberangnya. */}
          {mark && <span className="absolute bottom-2 left-2 z-1 flex h-6 items-center">{mark}</span>}
        </span>
        {book.progress?.status === 'reading' && (
          <Progress
            value={shownPercent(book.progress)}
            aria-label="Progres baca"
            className="mt-2.5 h-1"
          />
        )}
        <span className="mt-2.5 line-clamp-2 pr-9 text-sm leading-snug font-semibold break-words">
          {series === book.series && seriesNumber(book)} {book.title}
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
          {typeof menu === 'function' ? menu(book) : <CardMenu book={book} shelf={shelf} />}
        </div>
      )}
    </li>
  )
}

function Row({ book, eager, shelf, linkState, mark, menu }: ItemProps) {
  const details = [
    book.series && `${book.series} ${seriesNumber(book)}`.trim(),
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
          <span className="flex items-center gap-1.5 overflow-x-clip text-sm text-muted-foreground">
            {book.is_private && <PrivateMark />}{' '}
            <span className="line-clamp-1 break-all">{book.authors.join(', ')}</span>
          </span>
          <span className="mt-1 flex items-center gap-2 text-[0.8125rem] text-muted-foreground">
            {mark}
            <span className="line-clamp-1 break-all">{details.join(' · ')}</span>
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
      {typeof menu === 'function'
        ? menu(book)
        : menu && <CardMenu book={book} shelf={shelf} />}
    </li>
  )
}

const CardMenu = ({ book, shelf }: { book: Book; shelf?: Shelf }) => (
  <ShelfMenu book={book} shelf={shelf}>
    <Button
      variant="ghost"
      size="icon"
      className={CARD_MENU_BUTTON}
      aria-label={`Simpan “${book.title}” ke rak`}
    >
      <Ellipsis aria-hidden />
    </Button>
  </ShelfMenu>
)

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
