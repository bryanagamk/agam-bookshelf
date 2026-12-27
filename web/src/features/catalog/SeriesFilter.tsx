import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { readerPath, seriesNumber } from '@/features/book/book'
import { mostUsedQuery, seriesBooksQuery } from './queries'
import { seriesProgress } from './series-progress'
import { SeriesRowSkeleton } from './SeriesFallback'

const loadPicker = () => import('./SeriesPicker')
const SeriesPicker = lazy(loadPicker)

/** Lebih dari ini tidak lagi nyaman digeser; sisanya ada di "Lihat semua". */
const TOP = 12
/** Sisa ruang di tepi, supaya terlihat bahwa masih ada chip di sebelahnya. */
const EDGE = 16

/** Baris seri di bawah kolom cari, lalu kepala seri yang sedang dipilih. */
export default function SeriesFilter({
  chosen,
  onSelect,
  row,
  quiet,
}: SeriesRowProps & {
  /** Tidak perlu bila kartu "Seri" ada di samping katalog. */
  row: boolean
}) {
  return (
    <>
      {row && <SeriesRow chosen={chosen} onSelect={onSelect} quiet={quiet} />}
      {chosen && <SeriesHeader key={chosen} name={chosen} quiet={quiet} />}
    </>
  )
}

interface SeriesRowProps {
  chosen?: string
  onSelect: (series: string | undefined) => void
  /** Bukunya sendiri gagal dimuat, dan itu sudah tertulis di bawahnya. */
  quiet: boolean
}

/** Yang paling banyak bukunya lebih dulu. Mengetuk yang sudah dipilih melepasnya. */
function SeriesRow({ chosen, onSelect, quiet }: SeriesRowProps) {
  const { data, isPending, isFetching, hasNextPage, refetch } = useInfiniteQuery(
    mostUsedQuery('series'),
  )
  const counts = new Map(
    data?.pages.flatMap((page) => page.items).map((item) => [item.name, item.book_count]),
  )
  const top = [...counts.keys()].slice(0, TOP)
  // Dipilih dari tempat lain. Tetap di sini setelah dilepas, supaya fokus tidak hilang.
  const [extra, setExtra] = useState<string>()
  if (chosen && chosen !== extra && !isPending && !top.includes(chosen)) setExtra(chosen)
  const names = extra && !top.includes(extra) ? [extra, ...top] : top

  const row = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const item = row.current?.querySelector('[data-state=on]')?.getBoundingClientRect()
    if (!item) return
    const box = row.current!.getBoundingClientRect()
    if (item.left < box.left || item.right > box.right)
      row.current!.scrollLeft += item.left - box.left - EDGE
  }, [chosen, extra, isPending])

  if (isPending) return <SeriesRowSkeleton />
  if ((data || quiet) && names.length === 0) return null
  return (
    <div className="mt-4">
      <div className="mb-2 flex h-5 items-center justify-between gap-2">
        <h2 id="pilih-seri" className="text-sm font-semibold">
          Seri
        </h2>
        {(counts.size > TOP || hasNextPage) && <AllSeries chosen={chosen} onSelect={onSelect} />}
      </div>
      {names.length > 0 && (
        // Bantalannya memberi tempat bagi garis fokus, yang kalau tidak terpotong. `relative`: tulisan
        // `sr-only` di dalamnya ikut tergulir, bukan melebarkan halaman.
        <ToggleGroup
          ref={row}
          type="single"
          spacing={2}
          aria-labelledby="pilih-seri"
          className="relative -mx-4 -my-1 w-auto overflow-x-auto rounded-none px-4 py-1 [scrollbar-width:none] motion-safe:scroll-smooth md:-mx-1 md:px-1 dense:[scrollbar-width:thin]"
          value={chosen ?? ''}
          onValueChange={(name) => onSelect(name || undefined)}
        >
          {names.map((name) => (
            <ToggleGroupItem
              key={name}
              value={name}
              className="max-w-64 rounded-full bg-secondary px-4 data-[state=on]:bg-foreground data-[state=on]:text-background"
            >
              <span className="truncate">{name}</span>{' '}
              {counts.has(name) && (
                <span className="font-normal tabular-nums opacity-70">
                  {counts.get(name)} <span className="sr-only">buku</span>
                </span>
              )}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      )}
      {!data && !quiet && (
        <p role="alert" className="flex min-h-11 items-center gap-3 text-sm dense:min-h-9">
          Seri gagal dimuat.
          <Button
            variant="link"
            className="px-0 dense:px-0"
            loading={isFetching}
            onClick={() => void refetch()}
          >
            Coba lagi
          </Button>
        </p>
      )}
    </div>
  )
}

function AllSeries(props: Pick<SeriesRowProps, 'chosen' | 'onSelect'>) {
  const [open, setOpen] = useState(false)
  const [opened, setOpened] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    // Gagal di sini tidak apa-apa: dicoba lagi saat dibuka.
    loadPicker().catch(() => {})
  }, [])
  return (
    <>
      <Button
        ref={trigger}
        variant="link"
        className="px-0 dense:px-0"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setOpened(true)
          setOpen(!open)
        }}
      >
        Lihat semua <span className="sr-only">seri</span>
      </Button>
      {opened && (
        <Suspense>
          <SeriesPicker {...props} open={open} onClose={() => setOpen(false)} trigger={trigger} />
        </Suspense>
      )}
    </>
  )
}

/** Tentang seluruh seri, juga bila pencarian atau filter lain menyaring buku di bawahnya. */
function SeriesHeader({ name, quiet }: { name: string; quiet: boolean }) {
  const { data, isPending, isFetching, refetch } = useQuery(seriesBooksQuery(name))
  if (data?.length === 0) return null
  const failed = !data && !isPending && !quiet
  const { total, finished, next } = seriesProgress(data ?? [])
  return (
    <div className="mt-6 flex min-h-12.5 items-center justify-between gap-4">
      <div className="min-w-0">
        <h2 className="line-clamp-5 text-xl font-bold tracking-tight break-words">{name}</h2>
        {data && (
          <p className="mt-0.5 text-sm text-muted-foreground">
            {finished} dari {total} buku selesai
          </p>
        )}
        {isPending && <Skeleton className="mt-1.5 h-4 w-32" />}
        {failed && (
          <p role="alert" className="mt-0.5 text-sm text-muted-foreground">
            Progres seri gagal dimuat.
          </p>
        )}
      </div>
      {isPending && <Skeleton className="h-11 w-28 shrink-0 rounded-full dense:h-9" />}
      {failed && (
        <Button
          variant="secondary"
          className="rounded-full"
          loading={isFetching}
          onClick={() => void refetch()}
        >
          Coba lagi
        </Button>
      )}
      {next && (
        <Button asChild className="rounded-full">
          <Link to={readerPath(next.book.id)}>
            {`${next.action} ${seriesNumber(next.book)}`.trim()}
            <span className="sr-only">: {next.book.title}</span>
          </Link>
        </Button>
      )}
    </div>
  )
}
