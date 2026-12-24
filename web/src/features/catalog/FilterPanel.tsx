import { useInfiniteQuery } from '@tanstack/react-query'
import { useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  FILTER_LABELS,
  PANEL_FILTERS,
  valuesOf,
  withValues,
  type CatalogParams,
  type FilterName,
} from './catalog-params'
import { FilterPanelSkeleton } from './FilterPanelFallback'
import { FilterValues } from './FilterValues'
import { mostUsedQuery } from './queries'

/** Satu kartu per filter, di samping katalog. */
export default function FilterPanel({
  params,
  onChange,
}: {
  params: CatalogParams
  onChange: (change: Partial<CatalogParams>) => void
}) {
  const lists = [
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
  return (
    <div className="grid gap-4">
      {PANEL_FILTERS.map((name) => (
        <NamesCard
          key={name}
          name={name}
          selected={valuesOf(params, name)}
          onSelect={(values) => onChange(withValues(name, values))}
        />
      ))}
    </div>
  )
}

const useMostUsed = (name: FilterName) => useInfiniteQuery(mostUsedQuery(name))

function NamesCard({
  name,
  selected,
  onSelect,
}: {
  name: FilterName
  selected: string[]
  onSelect: (values: string[]) => void
}) {
  const id = useId()
  const card = useRef<HTMLElement>(null)
  const { data } = useMostUsed(name)
  if (data?.pages[0]?.items.length === 0 && selected.length === 0) return null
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
        {selected.length > 0 && (
          <Button
            variant="link"
            className="px-0 dense:px-0"
            onClick={() => {
              onSelect([])
              card.current?.focus({ preventScroll: true })
            }}
          >
            Hapus <span className="sr-only">filter {FILTER_LABELS[name].toLowerCase()}</span>
          </Button>
        )}
      </div>
      <FilterValues collapsible name={name} selected={selected} onSelect={onSelect} />
    </section>
  )
}
