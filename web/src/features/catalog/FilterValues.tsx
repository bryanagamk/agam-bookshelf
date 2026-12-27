import { useInfiniteQuery } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { useEffect, useState } from 'react'
import { errorMessage } from '@/api/errors'
import { SearchField } from '@/components/SearchField'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { useLoadMore } from '@/lib/use-load-more'
import { cn } from '@/lib/utils'
import { FILTER_LABELS, MAX_VALUES, type NameFilter } from './catalog-params'
import { filterValueLabel } from './filter-value-label'
import { mostUsedQuery } from './queries'

/** Daftar sampai sepanjang ini terlihat sekaligus, jadi tidak perlu kolom cari. */
const SHORT_LIST = 12
/** Yang tampil sebelum "Lihat semua". */
const TOP = 6

interface FilterValuesProps {
  name: NameFilter
  selected: string[]
  onSelect: (values: string[]) => void
  /** Mulai dari beberapa yang paling banyak dipakai. */
  collapsible?: boolean
}

/** Nilai satu filter, yang paling banyak bukunya di atas. Memilih yang sudah aktif melepasnya. */
export function FilterValues({ name, selected, onSelect, collapsible = false }: FilterValuesProps) {
  const [expanded, setExpanded] = useState(!collapsible)
  const [draft, setDraft] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setQ(draft.trim()), 300)
    return () => clearTimeout(timer)
  }, [draft])
  const query = useInfiniteQuery(mostUsedQuery(name, q))
  // Yang dilepas di sini tetap di tempatnya, supaya fokus tidak hilang dan bisa dipilih lagi.
  const [released, setReleased] = useState<string[]>([])
  const sentinel = useLoadMore(
    expanded && query.hasNextPage && !query.isFetching && !query.isError,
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

  // Jumlah buku bisa berubah di antara dua halaman, jadi sebuah nama bisa datang dua kali.
  const counts = new Map(
    query.data?.pages.flatMap((page) => page.items).map((item) => [item.name, item.book_count]),
  )
  const known = [...counts.keys()]
  const listed = expanded ? known : known.slice(0, TOP)
  const pinned =
    q === '' ? [...new Set([...selected, ...released])].filter((v) => !listed.includes(v)) : []
  const values = [...pinned, ...listed]
  const isFull = name !== 'series' && selected.length >= MAX_VALUES

  function toggle(value: string) {
    if (selected.includes(value)) {
      setReleased([...released, value])
      onSelect(selected.filter((other) => other !== value))
    } else onSelect(name === 'series' ? [value] : [...selected, value])
  }

  return (
    <>
      {/* Bahasa dicari server menurut kodenya, yang tidak dikenal pembaca. */}
      {expanded &&
        name !== 'language' &&
        (draft !== '' || q !== '' || known.length > SHORT_LIST) && (
          <SearchField
            label={`Cari ${label}`}
            placeholder={`Awal nama ${label}`}
            maxLength={100}
            className="my-2"
            value={draft}
            onChange={setDraft}
          />
        )}
      <ul
        aria-label={FILTER_LABELS[name]}
        className={cn(
          '-mx-2',
          collapsible &&
            expanded &&
            'max-h-80 overflow-y-auto overscroll-contain [scrollbar-width:thin]',
        )}
      >
        {values.map((value) => (
          <li key={value}>
            <Value
              single={name === 'series'}
              label={filterValueLabel(name, value)}
              count={counts.get(value)}
              active={selected.includes(value)}
              disabled={isFull && !selected.includes(value)}
              onToggle={() => toggle(value)}
            />
          </li>
        ))}
        {expanded && query.hasNextPage && !query.isError && (
          <li aria-hidden>
            <div ref={sentinel} className="px-2 py-3">
              <Skeleton className="h-5 w-3/5" />
            </div>
          </li>
        )}
      </ul>
      {isFull && (
        <p className="py-2 text-sm text-muted-foreground">Paling banyak {MAX_VALUES} pilihan.</p>
      )}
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
      {collapsible && (known.length > TOP || expanded) && (
        <Button
          variant="link"
          className="px-0 dense:px-0"
          aria-expanded={expanded}
          onClick={() => {
            setExpanded(!expanded)
            setDraft('')
            setQ('')
            setReleased([])
          }}
        >
          {expanded ? 'Lebih sedikit' : 'Lihat semua'} <span className="sr-only">{label}</span>
        </Button>
      )}
    </>
  )
}

const ROW =
  'flex min-h-11 w-full items-center gap-3 rounded-lg px-2 text-left text-sm hover:bg-accent dense:min-h-9'

function Value({
  single,
  label,
  count,
  active,
  disabled,
  onToggle,
}: {
  single: boolean
  label: string
  /** Tidak diketahui untuk pilihan yang belum termuat atau sudah tidak dipakai buku apa pun. */
  count?: number
  active: boolean
  disabled: boolean
  onToggle: () => void
}) {
  const content = (
    <>
      <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">{label}</span>{' '}
      {single && active && <Check aria-hidden className="size-4 shrink-0" />}
      {count !== undefined && (
        <span className="shrink-0 font-normal text-muted-foreground tabular-nums">
          {count} <span className="sr-only">buku</span>
        </span>
      )}
    </>
  )
  if (single) {
    return (
      <button
        type="button"
        aria-pressed={active}
        onClick={onToggle}
        className={cn(
          ROW,
          '-outline-offset-2 aria-pressed:font-semibold aria-pressed:text-primary',
        )}
      >
        {content}
      </button>
    )
  }
  return (
    <label className={cn(ROW, disabled && 'opacity-50')}>
      <Checkbox checked={active} disabled={disabled} onCheckedChange={onToggle} />
      {content}
    </label>
  )
}
