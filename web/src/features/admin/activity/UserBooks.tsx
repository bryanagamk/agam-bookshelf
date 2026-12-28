import type { InfiniteData, UseInfiniteQueryResult } from '@tanstack/react-query'
import { useMemo } from 'react'
import { Link } from 'react-router'
import { errorMessage } from '@/api/errors'
import type { components } from '@/api/schema'
import { BookCover } from '@/components/BookCover'
import { LoadFailed } from '@/components/LoadFailed'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { bookPath, READING_STATUS, shownPercent } from '@/features/book/book'
import { openedFrom } from '@/lib/came-from-app'
import { useLoadMore } from '@/lib/use-load-more'
import { formatDate } from '@/lib/format-date'
import { Nothing, RowsSkeleton } from './parts'
import type { UserBook } from './queries'

const EAGER = 6

/** Buku beserta progres pengguna yang sedang dilihat, bukan progres admin. */
export function UserBooks({
  query,
  empty,
  from,
}: {
  query: UseInfiniteQueryResult<InfiniteData<components['schemas']['UserBookPage']>>
  empty: string
  /** Alamat halaman ini, untuk tombol kembali di detail buku. */
  from: string
}) {
  const { data, error, isFetching, hasNextPage, isFetchNextPageError } = query
  // Buku bisa berpindah halaman bila pengguna itu membaca di antara dua request.
  const books = useMemo(() => {
    const items = data?.pages.flatMap((page) => page.items) ?? []
    return [...new Map(items.map((item) => [item.book.id, item])).values()]
  }, [data])
  const sentinel = useLoadMore(
    hasNextPage && !isFetching && !isFetchNextPageError,
    () => void query.fetchNextPage(),
  )
  if (!data) {
    if (!error) return <RowsSkeleton label="Memuat buku…" />
    return (
      <LoadFailed
        title="Buku gagal dimuat"
        error={error}
        isFetching={isFetching}
        onRetry={() => void query.refetch()}
      />
    )
  }
  if (books.length === 0) return <Nothing>{empty}</Nothing>
  return (
    <>
      <ul aria-label="Buku" className="max-w-3xl divide-y">
        {books.map((item, index) => (
          <Row key={item.book.id} item={item} eager={index < EAGER} from={from} />
        ))}
      </ul>
      {isFetchNextPageError ? (
        <div className="mt-6 grid max-w-3xl justify-items-center gap-3 text-center text-sm">
          <p role="alert">Buku berikutnya gagal dimuat. {errorMessage(error)}</p>
          <Button
            variant="secondary"
            className="rounded-full"
            loading={isFetching}
            onClick={() => void query.fetchNextPage()}
          >
            Coba lagi
          </Button>
        </div>
      ) : (
        hasNextPage && (
          <div ref={sentinel}>
            <RowsSkeleton label="Memuat buku berikutnya…" />
          </div>
        )
      )}
    </>
  )
}

function Row(props: { item: UserBook; eager: boolean; from: string }) {
  const { item, eager, from } = props
  const { book, progress } = item
  // Ditandai belum dibaca tanpa pernah dibuka: halaman 1 dan 0% tidak berarti apa-apa.
  const hasPosition = progress && (progress.status !== 'unread' || progress.percentage > 0)
  return (
    <li>
      <Link
        to={bookPath(book.id)}
        state={openedFrom(from)}
        className="group flex items-center gap-4 rounded-md py-3"
      >
        <BookCover
          book={{ ...book, authors: [] }}
          eager={eager}
          className="w-12 shrink-0 rounded-sm"
        />
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 leading-snug font-semibold break-words group-hover:underline">
            {book.title}
          </span>
          {progress ? (
            <>
              <span className="mt-0.5 block text-sm text-muted-foreground">
                {READING_STATUS[progress.status]}
                {hasPosition && ` · halaman ${progress.page} dari ${book.page_count}`}
              </span>
              {/* Pada buku yang ditandai belum dibaca, waktunya bukan waktu membaca. */}
              {progress.status !== 'unread' && progress.updated_at && (
                <span className="block text-[0.8125rem] text-muted-foreground">
                  Terakhir dibaca {formatDate(progress.updated_at)}
                </span>
              )}
            </>
          ) : (
            <span className="mt-0.5 block text-sm text-muted-foreground">Belum dibuka</span>
          )}
        </span>
        {hasPosition && (
          <span className="flex shrink-0 items-center gap-3 text-sm font-medium tabular-nums">
            <Progress
              value={shownPercent(progress)}
              aria-label="Progres baca"
              className="h-1 w-32 max-md:hidden"
            />
            <span className="min-w-10 text-right">{shownPercent(progress)}%</span>
          </span>
        )}
      </Link>
    </li>
  )
}
