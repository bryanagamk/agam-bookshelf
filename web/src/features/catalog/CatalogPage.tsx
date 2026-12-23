import {
  useInfiniteQuery,
  useQuery,
  type InfiniteData,
  type UseInfiniteQueryResult,
} from '@tanstack/react-query'
import { BookOpen, CloudAlert, SearchX, Upload, X, type LucideIcon } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { ApiError, errorMessage } from '@/api/errors'
import type { components } from '@/api/schema'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { useCurrentUser } from '@/features/auth/current-user'
import { useLoadMore } from '@/lib/use-load-more'
import { usePageTitle } from '@/lib/use-page-title'
import { cn } from '@/lib/utils'
import { BookItems, BookItemsSkeleton } from './BookItems'
import {
  FILTER_LABELS,
  FILTERS,
  isFiltering,
  readParams,
  writeParams,
  type CatalogParams,
} from './catalog-params'
import { useCatalogView, type CatalogView } from './catalog-view'
import { CatalogOptions } from './CatalogOptions'
import { CatalogSearch } from './CatalogSearch'
import { ContinueReading, ContinueReadingSkeleton } from './ContinueReading'
import { booksQuery, continueReadingQuery } from './queries'

type BooksResult = UseInfiniteQueryResult<InfiniteData<components['schemas']['BookPage']>>

const NO_FILTERS = {
  q: undefined,
  tag: undefined,
  author: undefined,
  series: undefined,
}

export function Component() {
  usePageTitle('Katalog')
  const [search, setSearch] = useSearchParams()
  const params = useMemo(() => readParams(search), [search])
  const filtering = isFiltering(params)
  const [view, setView] = useCatalogView()
  const continuing = useQuery(continueReadingQuery)
  const list = useInfiniteQuery(booksQuery(params))
  const libraryIsEmpty =
    !filtering && !list.isPlaceholderData && list.data?.pages[0]?.items.length === 0
  // Setelah user mulai memakai kontrolnya, jangan pernah menggantinya dengan kerangka memuat.
  const [touched, setTouched] = useState(false)
  const toolbar = useKeepInView(filtering)

  function change(next: Partial<CatalogParams>, options?: { replace: boolean }) {
    setTouched(true)
    setSearch((old) => writeParams({ ...readParams(old), ...next }), {
      ...options,
      preventScrollReset: true,
    })
  }

  return (
    <>
      <h1 className="sr-only">Katalog</h1>
      {/* "Lanjutkan membaca" ditunggu dulu, supaya grid tidak terdorong turun setelah tampil. */}
      {!filtering && !touched && continuing.isPending ? (
        <SkeletonGroup label="Memuat katalog…">
          <ContinueReadingSkeleton />
          <div className="mb-6 h-12 max-w-md rounded-full bg-secondary" />
          <BookItemsSkeleton view={view} />
        </SkeletonGroup>
      ) : libraryIsEmpty ? (
        <EmptyLibrary />
      ) : (
        <>
          {!filtering && <ContinueReading books={continuing.data?.items ?? []} />}
          <section aria-label="Semua buku">
            <div ref={toolbar} className="flex scroll-mt-18 items-start gap-2 md:scroll-mt-4">
              <CatalogSearch
                className="flex-1 md:max-w-md"
                value={params.q ?? ''}
                // Tombol kembali tidak perlu mengulang setiap jeda mengetik.
                onChange={(q) => change({ q }, { replace: true })}
              />
              <CatalogOptions params={params} onChange={change} view={view} onView={setView} />
            </div>
            <ActiveFilters params={params} onChange={change} />
            <Results query={list} q={params.q} view={view} onReset={() => change(NO_FILTERS)} />
          </section>
        </>
      )}
    </>
  )
}

/** "Lanjutkan membaca" di atasnya muncul dan hilang; kolom cari tidak boleh ikut keluar dari layar. */
function useKeepInView(changed: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  const previous = useRef(changed)
  useLayoutEffect(() => {
    if (previous.current === changed) return
    previous.current = changed
    const top = ref.current?.getBoundingClientRect().top ?? 0
    if (top < 0 || top > window.innerHeight / 2) ref.current?.scrollIntoView({ block: 'start' })
  }, [changed])
  return ref
}

function ActiveFilters({
  params,
  onChange,
}: {
  params: CatalogParams
  onChange: (change: Partial<CatalogParams>) => void
}) {
  const active = FILTERS.filter((name) => params[name])
  if (active.length === 0) return null
  return (
    <ul aria-label="Filter aktif" className="mt-3 flex flex-wrap gap-2">
      {active.map((name) => (
        <li key={name} className="max-w-full">
          <Button
            variant="secondary"
            className="max-w-full rounded-full pr-3 pl-4"
            onClick={() => {
              onChange({ [name]: undefined })
              // Tombol ini hilang; jangan jatuhkan fokus ke <body>.
              document.getElementById('main')?.focus({ preventScroll: true })
            }}
          >
            <span className="sr-only">Hapus filter</span>
            <span className="truncate">
              <span className="font-normal text-muted-foreground">{FILTER_LABELS[name]}:</span>{' '}
              {params[name]}
            </span>
            <X aria-hidden />
          </Button>
        </li>
      ))}
    </ul>
  )
}

/** Cursor tidak cocok lagi dengan daftarnya: susun ulang dari halaman pertama. */
const isRejectedCursor = (error: unknown) =>
  error instanceof ApiError && error.code === 'bad_request'

function Results({
  query,
  q,
  view,
  onReset,
}: {
  query: BooksResult
  q?: string
  view: CatalogView
  onReset: () => void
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
      <Notice icon={CloudAlert} title="Buku gagal dimuat" description={errorMessage(error)}>
        <Button className="rounded-full" loading={isFetching} onClick={() => void query.refetch()}>
          Coba lagi
        </Button>
      </Notice>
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
          <BookItems books={books} view={view} />
        </div>
      ) : (
        <NoMatch q={q} onReset={onReset} />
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

function Notice({
  icon: Icon,
  title,
  description,
  children,
}: {
  icon: LucideIcon
  title: string
  description: string
  children?: ReactNode
}) {
  return (
    <Empty className="py-16">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Icon aria-hidden />
        </EmptyMedia>
        <EmptyTitle>
          <h2>{title}</h2>
        </EmptyTitle>
        <EmptyDescription className="max-w-full break-words">{description}</EmptyDescription>
      </EmptyHeader>
      {children && <EmptyContent>{children}</EmptyContent>}
    </Empty>
  )
}

function NoMatch({ q, onReset }: { q?: string; onReset: () => void }) {
  return (
    <Notice
      icon={SearchX}
      title="Tidak ada buku yang cocok"
      description={q ? `Tidak ada hasil untuk “${q}”.` : 'Tidak ada buku dengan filter ini.'}
    >
      <Button variant="secondary" className="rounded-full" onClick={onReset}>
        Tampilkan semua buku
      </Button>
    </Notice>
  )
}

function EmptyLibrary() {
  const isAdmin = useCurrentUser().data?.role === 'admin'
  return (
    <Notice
      icon={BookOpen}
      title="Perpustakaan masih kosong"
      description={
        isAdmin
          ? 'Unggah PDF pertama, lalu semua pembaca bisa membukanya dari sini.'
          : 'Buku yang diunggah admin akan muncul di sini.'
      }
    >
      {isAdmin && (
        <Button asChild className="rounded-full">
          <Link to="/admin/upload">
            <Upload aria-hidden />
            Unggah buku
          </Link>
        </Button>
      )}
    </Notice>
  )
}
