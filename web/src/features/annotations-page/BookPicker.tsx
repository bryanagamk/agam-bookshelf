import { useInfiniteQuery } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { useEffect, useState } from 'react'
import { errorMessage } from '@/api/errors'
import { BookCover } from '@/components/BookCover'
import { SearchField } from '@/components/SearchField'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Q_MAX } from '@/features/catalog/catalog-params'
import { booksQuery } from '@/features/catalog/queries'
import { useLoadMore } from '@/lib/use-load-more'

/** Daftar sampai sepanjang ini terlihat sekaligus, jadi tidak perlu kolom cari. */
const SHORT_LIST = 6

/** Yang terakhir dibaca di atas: di sanalah anotasi terbaru. Memilih yang sudah aktif melepasnya. */
export function BookPicker({
  selected,
  onSelect,
}: {
  selected?: number
  onSelect: (bookId: number | undefined) => void
}) {
  const [draft, setDraft] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setQ(draft.trim()), 300)
    return () => clearTimeout(timer)
  }, [draft])
  const query = useInfiniteQuery(booksQuery(q ? { q } : { sort: 'last_read' }))
  const books = query.data?.pages.flatMap((page) => page.items) ?? []
  const sentinel = useLoadMore(
    query.hasNextPage && !query.isFetching && !query.isError,
    () => void query.fetchNextPage(),
  )

  if (query.isPending) {
    return (
      <SkeletonGroup label="Memuat buku…" className="grid gap-3 py-2">
        {[0, 1, 2].map((index) => (
          <Skeleton key={index} className="h-12" />
        ))}
      </SkeletonGroup>
    )
  }
  return (
    <>
      {(draft !== '' || q !== '' || books.length > SHORT_LIST) && (
        <SearchField
          label="Cari buku"
          placeholder="Cari judul atau penulis"
          maxLength={Q_MAX}
          className="mb-2"
          value={draft}
          onChange={setDraft}
        />
      )}
      <ul aria-label="Buku" className="-mx-2">
        {books.map((book) => (
          <li key={book.id}>
            <button
              type="button"
              aria-pressed={book.id === selected}
              onClick={() => onSelect(book.id === selected ? undefined : book.id)}
              className="flex min-h-14 w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left text-sm -outline-offset-2 hover:bg-accent aria-pressed:font-semibold aria-pressed:text-primary"
            >
              <BookCover book={book} className="w-8 shrink-0 rounded-sm" />
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 break-words">{book.title}</span>
                <span className="line-clamp-1 font-normal break-all text-muted-foreground">
                  {book.authors.join(', ')}
                </span>
              </span>
              {book.id === selected && <Check aria-hidden className="size-4 shrink-0" />}
            </button>
          </li>
        ))}
        {query.hasNextPage && !query.isError && (
          <li aria-hidden>
            <div ref={sentinel} className="px-2 py-2">
              <Skeleton className="h-10" />
            </div>
          </li>
        )}
      </ul>
      {query.isError ? (
        <div className="flex flex-wrap items-center gap-x-3 text-sm">
          <p role="alert" className="text-destructive">
            {errorMessage(query.error)}
          </p>
          <Button
            variant="link"
            className="px-0 dense:px-0"
            loading={query.isFetching}
            onClick={() =>
              void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())
            }
          >
            Coba lagi
          </Button>
        </div>
      ) : (
        books.length === 0 && (
          <p className="py-3 text-sm text-muted-foreground">
            {q ? `Tidak ada buku yang cocok dengan “${q}”.` : 'Belum ada buku.'}
          </p>
        )
      )}
    </>
  )
}
