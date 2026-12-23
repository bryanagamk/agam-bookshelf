import {
  useInfiniteQuery,
  useQuery,
  type InfiniteData,
  type UseInfiniteQueryResult,
} from '@tanstack/react-query'
import { BookOpen, CloudAlert, SearchX, Upload, X, type LucideIcon } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigationType, useSearchParams } from 'react-router'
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
import type { Book } from '@/features/book/book'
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

const NO_FILTERS = { tag: undefined, author: undefined, series: undefined }

export function Component() {
  usePageTitle('Katalog')
  const [search, setSearch] = useSearchParams()
  const params = useMemo(() => readParams(search), [search])
  const filtering = isFiltering(params)
  const [view, setView] = useCatalogView()
  const list = useInfiniteQuery(booksQuery(params))
  const libraryIsEmpty =
    !filtering && !list.isPlaceholderData && list.data?.pages[0]?.items.length === 0
  // Setelah user mulai memakai kontrolnya, jangan pernah menggantinya dengan kerangka memuat.
  const [touched, setTouched] = useState(false)
  const continuing = useContinueReading({ listReady: !list.isPending, skip: touched, filtering })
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
      {continuing.waiting ? (
        <SkeletonGroup label="Memuat katalog…">
          <ContinueReadingSkeleton />
          <div className="mb-6 h-12 max-w-md rounded-full bg-secondary" />
          <BookItemsSkeleton view={view} />
        </SkeletonGroup>
      ) : libraryIsEmpty ? (
        <EmptyLibrary />
      ) : (
        <>
          {!filtering && <ContinueReading books={continuing.books} />}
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
            <Results query={list} params={params} view={view} onChange={change} />
          </section>
        </>
      )}
    </>
  )
}

const MAX_WAIT_MS = 1000

/**
 * Bagian di atas kolom cari: halaman baru tampil setelah isinya pasti, karena yang datang
 * belakangan akan mendorong semua di bawahnya. Yang terlambat tampil saat katalog dibuka lagi.
 */
function useContinueReading({
  listReady,
  skip,
  filtering,
}: {
  listReady: boolean
  skip: boolean
  filtering: boolean
}) {
  const { data, isPending } = useQuery(continueReadingQuery)
  // Kembali ke daftar yang sudah dimuat: tampil seketika, supaya posisi gulirnya bisa dipulihkan.
  const isBack = useNavigationType() === 'POP'
  const [late, setLate] = useState(listReady && isBack)
  const [shown, setShown] = useState<Book[] | null>(null)
  useEffect(() => {
    if (!listReady) return
    const timer = setTimeout(() => setLate(true), MAX_WAIT_MS)
    return () => clearTimeout(timer)
  }, [listReady])

  const waiting = !filtering && !skip && !shown && (!listReady || (isPending && !late))
  const latest = data?.items ?? []
  if (!filtering && !waiting) {
    if (!shown) setShown(latest)
    // Isi yang lebih baru hanya bila tingginya tetap sama.
    else if (latest !== shown && latest.length > 0 && latest.length === shown.length)
      setShown(latest)
  }
  return { books: shown ?? [], waiting }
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

/** Untuk tombol yang hilang setelah ditekan: fokus tidak boleh jatuh ke <body>. */
const focusMain = () => document.getElementById('main')?.focus({ preventScroll: true })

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
              focusMain()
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
  params,
  view,
  onChange,
}: {
  query: BooksResult
  params: CatalogParams
  view: CatalogView
  onChange: (change: Partial<CatalogParams>) => void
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
