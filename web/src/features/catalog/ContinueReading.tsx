import { Link } from 'react-router'
import { BookCover } from '@/components/BookCover'
import { PrivateMark } from '@/components/PrivateMark'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { useCurrentUser } from '@/features/auth/current-user'
import { readerPath, shownPercent, type Book } from '@/features/book/book'
import { OfflineMark } from '@/features/offline/OfflineMark'
import { useSavedIds } from '@/features/offline/saved'
import { cn } from '@/lib/utils'

/** Buku terakhir yang menonjol, lalu paling banyak dua lagi. Semuanya langsung membuka reader. */
export function ContinueReading({ books }: { books: Book[] }) {
  const saved = useSavedIds(useCurrentUser().data?.id)
  const [current, ...others] = books
  if (!current) return null
  return (
    <section aria-labelledby="lanjutkan" className="mb-9 md:mb-12">
      <h2 id="lanjutkan" className="mb-4 text-xl font-bold tracking-tight">
        Lanjutkan membaca
      </h2>
      <div className="grid grid-cols-1 gap-x-10 gap-y-5 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Link
          to={readerPath(current.id)}
          className="group flex items-center gap-5 rounded-lg outline-offset-8"
        >
          <span
            className="group/cover relative shrink-0"
            data-marked={saved.has(current.id) ? '' : undefined}
          >
            <BookCover book={current} eager className="w-28 md:w-36" />
            {saved.has(current.id) && <OfflineMark className="absolute bottom-2 left-2 z-1" />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="line-clamp-3 text-lg leading-snug font-semibold break-words group-hover:underline md:text-2xl">
              {current.title}
            </span>
            <span className="mt-1 line-clamp-1 break-all text-muted-foreground">
              {current.authors.join(', ')}
            </span>
            {' '}
            {current.is_private && <PrivateMark className="mt-2" />}
            <ReadingProgress book={current} className="mt-5" />
            {current.progress && (
              <span className="mt-1.5 block text-sm text-muted-foreground">
                Halaman {current.progress.page} dari {current.page_count}
              </span>
            )}
          </span>
        </Link>
        {others.length > 0 && (
          <ul className="grid grid-cols-1 content-center gap-4 sm:grid-cols-2 md:grid-cols-1">
            {others.map((book) => (
              <li key={book.id} className="min-w-0">
                <Link
                  to={readerPath(book.id)}
                  className="group flex items-center gap-4 rounded-lg outline-offset-4"
                >
                  <BookCover book={book} eager className="w-12 shrink-0 rounded-sm" />
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-1 font-medium break-all group-hover:underline">
                      {book.is_private && <PrivateMark className="mr-1 align-middle" />}{' '}
                      {book.title}
                    </span>
                    <span className="mt-2 flex items-center gap-3">
                      <ReadingProgress book={book} className="min-w-0 flex-1" />
                      {saved.has(book.id) && <OfflineMark />}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}

function ReadingProgress({ book, className }: { book: Book; className?: string }) {
  if (!book.progress) return null
  const percent = shownPercent(book.progress)
  return (
    <span className={cn('flex items-center gap-3 text-sm', className)}>
      <Progress value={percent} aria-label="Progres baca" className="h-1 max-w-72" />
      <span className="font-medium tabular-nums">{percent}%</span>
    </span>
  )
}

export function ContinueReadingSkeleton() {
  return (
    <div className="mb-9 md:mb-12">
      <Skeleton className="mb-4 h-7 w-52" />
      <div className="flex items-center gap-5">
        <Skeleton className="aspect-2/3 w-28 rounded-md md:w-36" />
        <div className="flex-1">
          <Skeleton className="h-5 w-4/5 max-w-80" />
          <Skeleton className="mt-3 h-4 w-2/5 max-w-40" />
          <Skeleton className="mt-6 h-1 w-full max-w-72" />
        </div>
      </div>
    </div>
  )
}
