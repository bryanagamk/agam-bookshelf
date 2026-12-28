import type { InfiniteData, UseInfiniteQueryResult } from '@tanstack/react-query'
import { SearchX, X } from 'lucide-react'
import { useMemo, useRef, type ReactNode, type Ref } from 'react'
import { ApiError, errorMessage } from '@/api/errors'
import type { components } from '@/api/schema'
import { LoadFailed } from '@/components/LoadFailed'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { Button } from '@/components/ui/button'
import type { Shelf } from '@/features/shelves/queries'
import { focusMain } from '@/lib/focus-main'
import { useLoadMore } from '@/lib/use-load-more'
import { cn } from '@/lib/utils'
import { BookItems, BookItemsSkeleton, type BookMenu } from './BookItems'
import {
  FILTER_LABELS,
  FILTERS,
  NO_FILTERS,
  valuesOf,
  withValues,
  type CatalogParams,
  type FilterName,
} from './catalog-params'
import type { CatalogView } from './catalog-view'
import { CatalogOptions } from './CatalogOptions'
import { CatalogSearch } from './CatalogSearch'
import { filterValueLabel } from './filter-value-label'
import { Notice } from './Notice'

type BooksResult = UseInfiniteQueryResult<InfiniteData<components['schemas']['BookPage']>>

interface BookBrowserProps {
  label: string
  query: BooksResult
  params: CatalogParams
  onChange: (change: Partial<CatalogParams>, options?: { replace: boolean }) => void
  view: CatalogView
  onView: (view: CatalogView) => void
  toolbar?: Ref<HTMLDivElement>
  /** Filter di balik tombol "Tampilan dan filter", bila sisanya ada di luar komponen ini. */
  filters?: readonly FilterName[]
  /** Pemilih seri di bawah kolom cari. */
  seriesFilter?: ReactNode
  /** Yang ditulis di "Filter aktif", bila sisanya bisa dilepas di tempat lain. */
  activeFilters?: readonly FilterName[]
  /** Rak sendiri yang isinya sedang ditampilkan: bukunya bisa dikeluarkan dari sana. */
  shelf?: Shelf
  /** Lihat `BookItems`. */
  linkState?: object
  menu?: BookMenu
}

/** Kolom cari, filter, dan daftar buku yang memuat halaman berikutnya sendiri. */
export function BookBrowser({
  label,
  query,
  params,
  onChange,
  view,
  onView,
  toolbar,
  filters = FILTERS,
  seriesFilter,
  activeFilters = FILTERS,
  shelf,
  linkState,
  menu,
}: BookBrowserProps) {
  return (
    <section aria-label={label}>
      <div ref={toolbar} className="flex scroll-mt-18 items-start gap-2 md:scroll-mt-4">
        <CatalogSearch
          className="flex-1 md:max-w-md"
          value={params.q ?? ''}
          // Tombol kembali tidak perlu mengulang setiap jeda mengetik.
          onChange={(q) => onChange({ q }, { replace: true })}
        />
        <CatalogOptions
          filters={filters}
          params={params}
          onChange={onChange}
          view={view}
          onView={onView}
        />
      </div>
      {seriesFilter}
      <ActiveFilters names={activeFilters} params={params} onChange={onChange} />
      <Results
        query={query}
        params={params}
        view={view}
        onChange={onChange}
        shelf={shelf}
        linkState={linkState}
        menu={menu}
      />
    </section>
  )
}

function ActiveFilters({
  names,
  params,
  onChange,
}: {
  names: readonly FilterName[]
  params: CatalogParams
  onChange: (change: Partial<CatalogParams>) => void
}) {
  const active = names.flatMap((name) => valuesOf(params, name).map((value) => ({ name, value })))
  if (active.length === 0) return null
  function remove(change: Partial<CatalogParams>) {
    onChange(change)
    focusMain()
  }
  return (
    <ul aria-label="Filter aktif" className="mt-3 flex flex-wrap gap-2">
      {active.map(({ name, value }) => (
        <li key={`${name} ${value}`} className="max-w-full">
          <Button
            variant="secondary"
            className="max-w-full rounded-full pr-3 pl-4"
            onClick={() =>
              remove(
                withValues(
                  name,
                  valuesOf(params, name).filter((other) => other !== value),
                ),
              )
            }
          >
            <span className="sr-only">Hapus filter</span>
            <span className="truncate">
              <span className="font-normal text-muted-foreground">{FILTER_LABELS[name]}:</span>{' '}
              {filterValueLabel(name, value)}
            </span>
            <X aria-hidden />
          </Button>
        </li>
      ))}
      {active.length > 1 && (
        <li>
          <Button variant="link" onClick={() => remove(Object.fromEntries(names.map((name) => [name, undefined])))}>
            Hapus semua <span className="sr-only">filter</span>
          </Button>
        </li>
      )}
    </ul>
  )
}

/** Cursor tidak cocok lagi dengan daftarnya: susun ulang dari halaman pertama. */
const isRejectedCursor = (error: unknown) =>
  error instanceof ApiError && error.code === 'bad_request'

function Results({
  query,
  params,
  view,
  onChange,
  shelf,
  linkState,
  menu,
}: {
  query: BooksResult
  params: CatalogParams
  view: CatalogView
  onChange: (change: Partial<CatalogParams>) => void
  shelf?: Shelf
  linkState?: object
  menu?: BookMenu
}) {
  const { data, error, isFetching, hasNextPage, isPlaceholderData } = query
  // Buku bisa berpindah halaman bila progresnya berubah di antara dua request.
  const books = useMemo(() => {
    const items = data?.pages.flatMap((page) => page.items) ?? []
    return [...new Map(items.map((book) => [book.id, book])).values()]
  }, [data])
  // Hanya sekali berturut-turut, supaya cursor yang selalu ditolak tidak berputar tanpa henti.
  const restarted = useRef(false)
  async function loadMore() {
    const { error: failure } = await query.fetchNextPage()
    if (isRejectedCursor(failure) && !restarted.current) {
      restarted.current = true
      await query.refetch()
    } else if (!failure) {
      restarted.current = false
    }
  }
  const sentinel = useLoadMore(
    hasNextPage && !isFetching && !query.isFetchNextPageError,
    () => void loadMore(),
  )

  if (!data && error) {
    return (
      <LoadFailed
        title="Buku gagal dimuat"
        error={error}
        isFetching={isFetching}
        onRetry={() => void query.refetch()}
      />
    )
  }
  if (!data) {
    return (
      <SkeletonGroup label="Memuat buku…" className="mt-6">
        <BookItemsSkeleton view={view} />
      </SkeletonGroup>
    )
  }
  return (
    <>
      <p role="status" className="sr-only">
        {!isPlaceholderData && `${books.length} buku${hasNextPage ? ', masih ada lagi' : ''}`}
      </p>
      {books.length > 0 ? (
        <div
          aria-busy={isPlaceholderData}
          className={cn('mt-6 transition-opacity', isPlaceholderData && 'opacity-60')}
        >
          <BookItems
            books={books}
            view={view}
            shelf={shelf}
            linkState={linkState}
            menu={menu}
            series={params.series}
          />
        </div>
      ) : (
        <NoMatch params={params} onChange={onChange} />
      )}
      {query.isFetchNextPageError ? (
        <div className="mt-10 grid justify-items-center gap-3 text-center text-sm">
          <p role="alert">Buku berikutnya gagal dimuat. {errorMessage(error)}</p>
          <Button
            variant="secondary"
            className="rounded-full"
            loading={isFetching}
            onClick={() => void (isRejectedCursor(error) ? query.refetch() : query.fetchNextPage())}
          >
            Coba lagi
          </Button>
        </div>
      ) : (
        hasNextPage && (
          <div ref={sentinel} className="mt-7 xl:mt-10">
            <SkeletonGroup label="Memuat buku berikutnya…">
              <BookItemsSkeleton view={view} count={view === 'grid' ? 5 : 3} />
            </SkeletonGroup>
          </div>
        )
      )}
    </>
  )
}

function NoMatch({
  params,
  onChange,
}: {
  params: CatalogParams
  onChange: (change: Partial<CatalogParams>) => void
}) {
  const filtered = FILTERS.some((name) => params[name])
  function reset(change: Partial<CatalogParams>) {
    onChange(change)
    focusMain()
  }
  return (
    <Notice
      icon={SearchX}
      title="Tidak ada buku yang cocok"
      description={
        params.q
          ? `Tidak ada hasil untuk “${params.q}”${filtered ? ' dengan filter ini' : ''}.`
          : 'Tidak ada buku dengan filter ini.'
      }
    >
      <div className="flex flex-wrap justify-center gap-2">
        {params.q && filtered && (
          <Button className="rounded-full" onClick={() => reset(NO_FILTERS)}>
            Hapus filter
          </Button>
        )}
        <Button
          variant="secondary"
          className="rounded-full"
          onClick={() => reset({ ...NO_FILTERS, q: undefined })}
        >
          Tampilkan semua buku
        </Button>
      </div>
    </Notice>
  )
}
