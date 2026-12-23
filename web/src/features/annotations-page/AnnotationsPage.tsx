import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { CloudAlert, Highlighter, SearchX, X } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useRef } from 'react'
import { Link, useSearchParams } from 'react-router'
import { ApiError, errorMessage } from '@/api/errors'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { HIGHLIGHT_COLORS } from '@/features/annotations/engine/color'
import { bookQuery } from '@/features/book/queries'
import { CatalogSearch } from '@/features/catalog/CatalogSearch'
import { Notice } from '@/features/catalog/Notice'
import { focusMain } from '@/lib/focus-main'
import { useLoadMore } from '@/lib/use-load-more'
import { cn } from '@/lib/utils'
import { AnnotationOptions } from './AnnotationOptions'
import { groupByBook } from './groups'
import {
  FILTERS,
  hasWords,
  NO_FILTERS,
  readParams,
  TYPES,
  writeParams,
  type AnnotationFilter,
  type AnnotationParams,
} from './params'
import { annotationsQuery } from './queries'
import { TransferButtons } from './TransferButtons'

/** Baru dibutuhkan setelah hasilnya datang, jadi dimuat bersamaan dengan pencariannya. */
const loadGroup = () => import('./AnnotationGroup')
const AnnotationGroup = lazy(loadGroup)

type Change = (change: Partial<AnnotationParams>, options?: { replace: boolean }) => void

export function Component() {
  const [search, setSearch] = useSearchParams()
  const params = useMemo(() => readParams(search), [search])
  useEffect(() => {
    // Gagal di sini tidak apa-apa: dicoba lagi saat hasilnya ditampilkan.
    loadGroup().catch(() => {})
  }, [])
  const change: Change = (next, options) =>
    setSearch((old) => writeParams({ ...readParams(old), ...next }), {
      ...options,
      preventScrollReset: true,
    })
  return (
    <>
      <PageHeader
        title="Anotasi"
        description="Highlight dan catatan Anda dari semua buku."
        actions={<TransferButtons bookId={params.book} />}
      />
      <div className="flex items-start gap-2">
        <CatalogSearch
          className="flex-1 md:max-w-md"
          label="Cari anotasi"
          placeholder="Cari kutipan atau catatan…"
          value={params.q ?? ''}
          // Tombol kembali tidak perlu mengulang setiap jeda mengetik.
          onChange={(q) => change({ q: q || undefined }, { replace: true })}
        />
        <AnnotationOptions params={params} onChange={change} />
      </div>
      <ActiveFilters params={params} onChange={change} />
      {/* Di luar Results: tertunda di dalamnya, pemuat halaman berikutnya tidak pernah terpasang. */}
      <Suspense fallback={<PageSkeleton />}>
        <Results params={params} onChange={change} />
      </Suspense>
    </>
  )
}

const FILTER_LABELS: Record<AnnotationFilter, string> = {
  type: 'Jenis',
  color: 'Warna',
  book: 'Buku',
}

function ActiveFilters({ params, onChange }: { params: AnnotationParams; onChange: Change }) {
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
              {name === 'book' ? (
                <BookTitle id={params.book!} />
              ) : name === 'type' ? (
                TYPES.find(({ value }) => value === params.type)?.label
              ) : (
                HIGHLIGHT_COLORS.find(({ id }) => id === params.color)?.label
              )}
            </span>
            <X aria-hidden />
          </Button>
        </li>
      ))}
    </ul>
  )
}

function BookTitle({ id }: { id: number }) {
  const { data, error } = useQuery(bookQuery(id))
  if (data) return data.title
  return error instanceof ApiError && error.status === 404 ? 'sudah dihapus' : '…'
}

/** Cursor tidak cocok lagi dengan daftarnya: susun ulang dari halaman pertama. */
const isRejectedCursor = (error: unknown) =>
  error instanceof ApiError && error.code === 'bad_request'

function Results({ params, onChange }: { params: AnnotationParams; onChange: Change }) {
  const query = useInfiniteQuery(annotationsQuery(params))
  const { data, error, isFetching, hasNextPage, isPlaceholderData } = query
  const groups = useMemo(() => groupByBook(data?.pages ?? []), [data])
  const count = groups.reduce((sum, { items }) => sum + items.length, 0)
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
  /** "Coba lagi" ditekan saat sebanyak ini tampil; tombolnya hilang begitu berhasil. */
  const retriedAt = useRef<number | null>(null)
  useEffect(() => {
    if (isFetching || retriedAt.current === null) return
    const before = retriedAt.current
    retriedAt.current = null
    if (document.activeElement !== document.body) return
    const next = document.querySelectorAll<HTMLElement>('[data-opens]')[before]
    if (before > 0 && next) next.focus({ preventScroll: true })
    else focusMain()
  }, [isFetching])
  const retry = (load: () => Promise<unknown>) => {
    retriedAt.current = count
    void load()
  }
  const sentinel = useLoadMore(
    hasNextPage && !isFetching && !query.isFetchNextPageError,
    () => void loadMore(),
  )

  if (!data && error) {
    return (
      <Notice icon={CloudAlert} title="Anotasi gagal dimuat" description={errorMessage(error)}>
        <Button className="rounded-full" loading={isFetching} onClick={() => retry(query.refetch)}>
          Coba lagi
        </Button>
      </Notice>
    )
  }
  if (!data) {
    return <PageSkeleton />
  }
  return (
    <>
      <p role="status" className="sr-only">
        {!isPlaceholderData && `${count} anotasi${hasNextPage ? ', masih ada lagi' : ''}`}
      </p>
      {count > 0 ? (
        <div
          aria-busy={isPlaceholderData}
          className={cn(
            '-mx-2.5 mt-6 grid max-w-3xl gap-8 transition-opacity md:mt-8',
            isPlaceholderData && 'opacity-60',
          )}
        >
          {groups.map((group) => (
            <AnnotationGroup key={group.key} group={group} />
          ))}
        </div>
      ) : (
        <Nothing params={params} onChange={onChange} />
      )}
      {query.isFetchNextPageError ? (
        <div className="mt-10 grid justify-items-center gap-3 text-center text-sm">
          <p role="alert">Anotasi berikutnya gagal dimuat. {errorMessage(error)}</p>
          <Button
            variant="secondary"
            className="rounded-full"
            loading={isFetching}
            onClick={() => retry(isRejectedCursor(error) ? query.refetch : query.fetchNextPage)}
          >
            Coba lagi
          </Button>
        </div>
      ) : (
        hasNextPage && (
          <div ref={sentinel} className="mt-8">
            <SkeletonGroup label="Memuat anotasi berikutnya…">
              <RowsSkeleton count={3} />
            </SkeletonGroup>
          </div>
        )
      )}
    </>
  )
}

function PageSkeleton() {
  return (
    <SkeletonGroup label="Memuat anotasi…" className="mt-6 md:mt-8">
      <RowsSkeleton count={5} />
    </SkeletonGroup>
  )
}

function RowsSkeleton({ count }: { count: number }) {
  return (
    <div className="grid gap-6">
      <div className="flex items-center gap-3">
        <Skeleton className="h-13 w-9 rounded-sm" />
        <Skeleton className="h-5 w-48" />
      </div>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="grid max-w-prose gap-2 pl-4">
          <Skeleton className="h-4" />
          <Skeleton className="h-4 w-3/5" />
        </div>
      ))}
    </div>
  )
}

function Nothing({ params, onChange }: { params: AnnotationParams; onChange: Change }) {
  const { q } = params
  const filtered = FILTERS.some((name) => params[name])
  if (!q && !filtered) {
    return (
      <Notice
        icon={Highlighter}
        title="Belum ada anotasi"
        description="Pilih teks saat membaca, lalu Tandai. Highlight dan catatannya terkumpul di sini."
      >
        <Button asChild className="rounded-full">
          <Link to="/">Buka katalog</Link>
        </Button>
      </Notice>
    )
  }
  function reset(change: Partial<AnnotationParams>) {
    onChange(change)
    focusMain()
  }
  return (
    <Notice
      icon={SearchX}
      title="Tidak ada anotasi yang cocok"
      description={
        q && !hasWords(q)
          ? 'Tanda baca tidak bisa dicari. Ketik kata atau angka.'
          : q
            ? `Tidak ada hasil untuk “${q}”${filtered ? ' dengan filter ini' : ''}.`
            : 'Tidak ada anotasi dengan filter ini.'
      }
    >
      <div className="flex flex-wrap justify-center gap-2">
        {q && filtered && (
          <Button className="rounded-full" onClick={() => reset(NO_FILTERS)}>
            Hapus filter
          </Button>
        )}
        <Button
          variant="secondary"
          className="rounded-full"
          onClick={() => reset({ ...NO_FILTERS, q: undefined })}
        >
          Tampilkan semua anotasi
        </Button>
      </div>
    </Notice>
  )
}
