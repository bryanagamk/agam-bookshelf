import { useInfiniteQuery } from '@tanstack/react-query'
import { useId, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { useOnline } from '@/lib/use-online'
import {
  FILTER_LABELS,
  PANEL_FILTERS,
  valuesOf,
  withValues,
  type CatalogParams,
  type FilterName,
  type NameFilter,
} from './catalog-params'
import { FilterPanelSkeleton } from './FilterPanelFallback'
import { FilterValues } from './FilterValues'
import { mostUsedQuery } from './queries'
import { RatingValues } from './RatingValues'

/** Satu kartu per filter, di samping katalog. */
export default function FilterPanel({
  params,
  onChange,
}: {
  params: CatalogParams
  onChange: (change: Partial<CatalogParams>) => void
}) {
  const isOnline = useOnline()
  const lists = [
    useMostUsed('series'),
    useMostUsed('language'),
    useMostUsed('tag'),
    useMostUsed('author'),
    useMostUsed('publisher'),
  ]
  // Semua kartu tampil bersamaan, supaya yang terlambat tidak menggeser yang sudah terlihat.
  const [ready, setReady] = useState(false)
  if (!ready) {
    if (lists.some((list) => list.isPending && list.failureCount === 0))
      return <FilterPanelSkeleton />
    setReady(true)
  }
  // Offline tanpa isi: halamannya sudah mengatakannya, tidak perlu diulang di setiap kartu.
  if (!isOnline && lists.every(({ data }) => !data)) return null
  const namesCard = (name: NameFilter) => (
    <NamesCard
      key={name}
      name={name}
      selected={valuesOf(params, name)}
      onSelect={(values) => onChange(withValues(name, values))}
    />
  )
  return (
    <div className="grid gap-4">
      {namesCard('series')}
      <Card
        name="min_rating"
        onClear={params.min_rating !== undefined && (() => onChange({ min_rating: undefined }))}
      >
        <RatingValues
          selected={params.min_rating}
          onSelect={(min_rating) => onChange({ min_rating })}
        />
      </Card>
      {PANEL_FILTERS.map(namesCard)}
    </div>
  )
}

const useMostUsed = (name: NameFilter) => useInfiniteQuery(mostUsedQuery(name))

function NamesCard({
  name,
  selected,
  onSelect,
}: {
  name: NameFilter
  selected: string[]
  onSelect: (values: string[]) => void
}) {
  const { data } = useMostUsed(name)
  if (data?.pages[0]?.items.length === 0 && selected.length === 0) return null
  return (
    <Card name={name} onClear={selected.length > 0 && (() => onSelect([]))}>
      <FilterValues collapsible name={name} selected={selected} onSelect={onSelect} />
    </Card>
  )
}

function Card({
  name,
  onClear,
  children,
}: {
  name: FilterName
  /** `false` bila tidak ada yang bisa dihapus. */
  onClear: false | (() => void)
  children: ReactNode
}) {
  const id = useId()
  const card = useRef<HTMLElement>(null)
  return (
    <section
      ref={card}
      aria-labelledby={id}
      tabIndex={-1}
      className="rounded-2xl border bg-card px-4 py-3 text-card-foreground outline-none"
    >
      <div className="flex min-h-9 items-center justify-between gap-2">
        <h2 id={id} className="font-semibold">
          {FILTER_LABELS[name]}
        </h2>
        {onClear && (
          <Button
            variant="link"
            className="px-0 dense:px-0"
            onClick={() => {
              onClear()
              card.current?.focus({ preventScroll: true })
            }}
          >
            Hapus <span className="sr-only">filter {FILTER_LABELS[name].toLowerCase()}</span>
          </Button>
        )}
      </div>
      {children}
    </section>
  )
}
