import { useInfiniteQuery } from '@tanstack/react-query'
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useNavigationType } from 'react-router'
import { networkError } from '@/api/errors'
import { LoadFailed } from '@/components/LoadFailed'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { Button } from '@/components/ui/button'
import { useOffline } from '@/features/auth/use-offline'
import { reloadPage } from '@/lib/reload'
import { useMediaQuery } from '@/lib/use-media-query'
import { usePageTitle } from '@/lib/use-page-title'
import { cn } from '@/lib/utils'
import { BookBrowser } from './BookBrowser'
import { BookItemsSkeleton } from './BookItems'
import { FILTERS, isFiltering, PANEL_FILTERS } from './catalog-params'
import { useCatalogView } from './catalog-view'
import { EmptyLibrary } from './EmptyLibrary'
import { FilterPanelFailure, FilterPanelSkeleton } from './FilterPanelFallback'
import { booksQuery, mostUsedQuery } from './queries'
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
    onRetry={() => void reloadPage()}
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
  const isWaiting = useWaiting({
    listReady: !list.isPending,
    rowPending: !hasPanel && series.isPending && series.failureCount === 0,
    skip: touched || filtering,
  })
  const toolbar = useKeepInView(filtering)

  if (libraryIsEmpty && !isWaiting) {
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
          {isWaiting ? (
            <SkeletonGroup label="Memuat katalog…">
              <div className="h-12 max-w-md rounded-full bg-secondary" />
              <div className={hasPanel ? 'h-6' : 'h-28 dense:h-26'} />
              <BookItemsSkeleton view={view} />
            </SkeletonGroup>
          ) : (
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
 * Baris seri ada di atas buku: halaman baru tampil setelah diketahui apakah ada seri, karena yang
 * hilang belakangan akan menarik naik semua di bawahnya.
 */
function useWaiting({
  listReady,
  rowPending,
  skip,
}: {
  listReady: boolean
  rowPending: boolean
  skip: boolean
}) {
  // Kembali ke daftar yang sudah dimuat: tampil seketika, supaya posisi gulirnya bisa dipulihkan.
  const isBack = useNavigationType() === 'POP'
  const [late, setLate] = useState(listReady && isBack)
  const [isShown, setIsShown] = useState(false)
  useEffect(() => {
    if (!listReady) return
    const timer = setTimeout(() => setLate(true), MAX_WAIT_MS)
    return () => clearTimeout(timer)
  }, [listReady])

  const isWaiting = !skip && !isShown && (!listReady || (rowPending && !late))
  if (!isWaiting && !isShown) setIsShown(true)
  return isWaiting
}

/** Hasil saringan mulai dari atas: kolom cari kembali ke layar bila tadi sudah tergulir jauh. */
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
