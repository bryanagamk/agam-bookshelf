import { useInfiniteQuery } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { useEffect, useState } from 'react'
import { errorMessage } from '@/api/errors'
import { SearchField } from '@/components/SearchField'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useLoadMore } from '@/lib/use-load-more'
import { FILTER_LABELS, type FilterName } from './catalog-params'
import { filterValuesQuery } from './queries'

/** Daftar sampai sepanjang ini terlihat sekaligus, jadi tidak perlu kolom cari. */
const SHORT_LIST = 12

/** Daftar tag, penulis, atau seri. Memilih yang sudah aktif melepasnya. */
export function FilterValues({
  name,
  selected,
  onSelect,
}: {
  name: FilterName
  selected?: string
  onSelect: (value: string | undefined) => void
}) {
  const [draft, setDraft] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setQ(draft.trim()), 300)
    return () => clearTimeout(timer)
  }, [draft])
  const query = useInfiniteQuery(filterValuesQuery(name, q))
  const values = query.data?.pages.flatMap((page) => page.items) ?? []
  const sentinel = useLoadMore(
    query.hasNextPage && !query.isFetching && !query.isError,
    () => void query.fetchNextPage(),
  )
  const label = FILTER_LABELS[name].toLowerCase()

  if (query.isPending) {
    return (
      <SkeletonGroup label={`Memuat ${label}…`} className="grid gap-5 py-3">
        {[0, 1, 2, 3].map((index) => (
          <Skeleton key={index} className="h-5 w-3/5" />
        ))}
      </SkeletonGroup>
    )
  }
  return (
    <>
      {(draft !== '' || q !== '' || values.length > SHORT_LIST) && (
        <SearchField
          label={`Cari ${label}`}
          placeholder={`Awal nama ${label}`}
          maxLength={100}
          className="my-2"
          value={draft}
          onChange={setDraft}
        />
      )}
      <ul aria-label={FILTER_LABELS[name]} className="-mx-2">
        {values.map((value) => (
          <li key={value.name}>
            <button
              type="button"
              aria-pressed={value.name === selected}
              onClick={() => onSelect(value.name === selected ? undefined : value.name)}
              className="flex min-h-11 w-full items-center gap-3 rounded-lg px-2 text-left text-sm -outline-offset-2 hover:bg-accent aria-pressed:font-semibold aria-pressed:text-primary dense:min-h-9"
            >
              <span className="line-clamp-2 min-w-0 flex-1 break-words">{value.name}</span>
              {value.name === selected && <Check aria-hidden className="size-4 shrink-0" />}
              <span className="shrink-0 font-normal text-muted-foreground tabular-nums">
                {value.book_count}
                <span className="sr-only"> buku</span>
              </span>
            </button>
          </li>
        ))}
        {query.hasNextPage && !query.isError && (
          <li aria-hidden>
            <div ref={sentinel} className="px-2 py-3">
              <Skeleton className="h-5 w-3/5" />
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
        values.length === 0 && (
          <p className="py-3 text-sm text-muted-foreground">
            {q ? `Tidak ada ${label} yang diawali “${q}”.` : `Belum ada ${label}.`}
          </p>
        )
      )}
    </>
  )
}
