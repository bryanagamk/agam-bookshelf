import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { BookOpen, Upload } from 'lucide-react'
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useNavigationType } from 'react-router'
import { networkError } from '@/api/errors'
import { LoadFailed } from '@/components/LoadFailed'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { Button } from '@/components/ui/button'
import { useCurrentUser } from '@/features/auth/current-user'
import { useOffline } from '@/features/auth/use-offline'
import { canUpload } from '@/features/auth/roles'
import type { Book } from '@/features/book/book'
import { useMediaQuery } from '@/lib/use-media-query'
import { usePageTitle } from '@/lib/use-page-title'
import { cn } from '@/lib/utils'
import { BookBrowser } from './BookBrowser'
import { BookItemsSkeleton } from './BookItems'
import { FILTERS, isFiltering, PANEL_FILTERS } from './catalog-params'
import { useCatalogView } from './catalog-view'
import { ContinueReading, ContinueReadingSkeleton } from './ContinueReading'
import { FilterPanelFailure, FilterPanelSkeleton } from './FilterPanelFallback'
import { Notice } from './Notice'
import { booksQuery, continueReadingQuery, mostUsedQuery } from './queries'
import { SeriesHeaderSkeleton, SeriesRowSkeleton } from './SeriesFallback'
import { useCatalogParams } from './use-catalog-params'

/** Mulai lebar ini (`xl`) grid masih lega di sampingnya, juga saat sidebar terbuka. */
const PANEL_FITS = '(width >= 80rem)'
const PANEL_ID = 'panel-filter'
/** Tidak dibutuhkan ponsel, dan katalog tetap berfungsi tanpanya. */
let filterPanel: ReturnType<typeof importFilterPanel> | undefined
const importFilterPanel = () =>
  import('./FilterPanel').catch(() => ({ default: FilterPanelFailure }))
const loadFilterPanel = () => (filterPanel ??= importFilterPanel())
const FilterPanel = lazy(loadFilterPanel)

/** Hampir selalu tampil, jadi diunduh bersama halamannya; hanya tidak menahannya. */
const loadSeriesFilter = import('./SeriesFilter').catch(() => ({ default: FilterPanelFailure }))
const SeriesFilter = lazy(() => loadSeriesFilter)
const WITHOUT_SERIES = FILTERS.filter((name) => name !== 'series')

const OfflineCatalog = lazy(() =>
  import('@/features/offline/OfflineCatalog').then(
    ({ OfflineCatalog }) => ({ default: OfflineCatalog }),
    () => ({ default: NoOfflineCatalog }),
  ),
)

export function Component() {
  usePageTitle('Katalog')
  const isOffline = useOffline()
  const [view] = useCatalogView()
  if (!isOffline) return <OnlineCatalog />
  return (
    <>
      <h1 className="sr-only">Katalog</h1>
      <Suspense fallback={<BookItemsSkeleton view={view} count={3} />}>
        <OfflineCatalog view={view} />
      </Suspense>
    </>
  )
}

/** Aplikasinya sendiri belum tersimpan di perangkat ini. */
const NoOfflineCatalog = () => (
  <LoadFailed
    title="Katalog gagal dimuat"
    error={networkError()}
    isFetching={false}
    onRetry={() => window.location.reload()}
  />
)

function OnlineCatalog() {
  // Setelah user mulai memakai kontrolnya, jangan pernah menggantinya dengan kerangka memuat.
  const [touched, setTouched] = useState(false)
  const [params, change] = useCatalogParams(() => setTouched(true))
  const filtering = isFiltering(params)
  const [view, setView] = useCatalogView()
  const list = useInfiniteQuery(booksQuery(params))
  const libraryIsEmpty =
    !filtering && !list.isPlaceholderData && list.data?.pages[0]?.items.length === 0
  const hasPanel = useMediaQuery(PANEL_FITS)
  const series = useInfiniteQuery(mostUsedQuery('series'))
  const hasSeriesRow = !hasPanel && series.data?.pages[0]?.items.length !== 0
  const canPickSeries = useCanPickSeries(hasPanel)
  const continuing = useContinueReading({
    listReady: !list.isPending,
    // Baris seri juga di atas buku: tanpa seri, tempatnya tidak perlu disediakan.
    rowPending: !hasPanel && series.isPending && series.failureCount === 0,
    skip: touched,
    filtering,
  })
  const toolbar = useKeepInView(filtering)

  if (libraryIsEmpty && !continuing.waiting) {
    return (
      <>
        <h1 className="sr-only">Katalog</h1>
        <EmptyLibrary />
      </>
    )
  }
  return (
    <>
      <h1 className="sr-only">Katalog</h1>
      {/* Panelnya di samping semuanya: letaknya tetap saat "Lanjutkan membaca" hilang karena difilter. */}
      <div className={cn(hasPanel && 'grid grid-cols-[minmax(0,1fr)_15rem] items-start gap-x-10')}>
        <div className="min-w-0">
          {/* Di urutan Tab, panelnya baru datang setelah semua buku. */}
          {hasPanel && (
            <Button
              className="sr-only focus:not-sr-only focus:absolute focus:z-10 focus:h-12 focus:rounded-full focus:px-5"
              onClick={() => document.getElementById(PANEL_ID)?.focus()}
            >
              Lompat ke filter
            </Button>
          )}
          {/* "Lanjutkan membaca" ditunggu dulu, supaya grid tidak terdorong turun setelah tampil. */}
          {continuing.waiting ? (
            <SkeletonGroup label="Memuat katalog…">
              <ContinueReadingSkeleton />
              <div className="mb-6 h-12 max-w-md rounded-full bg-secondary" />
              <BookItemsSkeleton view={view} />
            </SkeletonGroup>
          ) : (
            <>
              {!filtering && <ContinueReading books={continuing.books} />}
              <BookBrowser
                label="Semua buku"
                query={list}
                params={params}
                onChange={change}
                view={view}
                onView={setView}
                toolbar={toolbar}
                filters={hasPanel ? [] : ['min_rating', ...PANEL_FILTERS]}
                activeFilters={canPickSeries ? WITHOUT_SERIES : FILTERS}
                seriesFilter={
                  (hasSeriesRow || params.series) && (
                    <Suspense
                      fallback={
                        <>
                          {hasSeriesRow && <SeriesRowSkeleton />}
                          {params.series && <SeriesHeaderSkeleton />}
                        </>
                      }
                    >
                      <SeriesFilter
                        row={!hasPanel}
                        chosen={params.series}
                        quiet={list.isError && !list.data}
                        onSelect={(series) => change({ series })}
                      />
                    </Suspense>
                  )
                }
              />
            </>
          )}
        </div>
        {hasPanel && (
          <aside
            id={PANEL_ID}
            aria-label="Filter"
            tabIndex={-1}
            className="sticky top-4 max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl outline-none [scrollbar-width:thin]"
          >
            <Suspense fallback={<FilterPanelSkeleton />}>
              <FilterPanel params={params} onChange={change} />
            </Suspense>
          </aside>
        )}
      </div>
    </>
  )
}

/** Bila kode pemilihnya gagal dimuat, seri yang dipilih harus tetap bisa dilepas di "Filter aktif". */
function useCanPickSeries(hasPanel: boolean) {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let isCurrent = true
    const picker: Promise<{ default: unknown }> = hasPanel ? loadFilterPanel() : loadSeriesFilter
    void picker.then((module) => {
      if (isCurrent) setFailed(module.default === FilterPanelFailure)
    })
    return () => {
      isCurrent = false
    }
  }, [hasPanel])
  return !failed
}

const MAX_WAIT_MS = 1000

/**
 * Bagian di atas kolom cari: halaman baru tampil setelah isinya pasti, karena yang datang
 * belakangan akan mendorong semua di bawahnya. Yang terlambat tampil saat katalog dibuka lagi.
 */
function useContinueReading({
  listReady,
  rowPending,
  skip,
  filtering,
}: {
  listReady: boolean
  rowPending: boolean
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

  const waiting = !filtering && !skip && !shown && (!listReady || ((isPending || rowPending) && !late))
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

function EmptyLibrary() {
  const mayUpload = canUpload(useCurrentUser().data)
  return (
    <Notice
      icon={BookOpen}
      title="Perpustakaan masih kosong"
      description={
        mayUpload
          ? 'Unggah PDF pertama, lalu semua pembaca bisa membukanya dari sini.'
          : 'Buku yang sudah diunggah akan muncul di sini.'
      }
    >
      {mayUpload && (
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
