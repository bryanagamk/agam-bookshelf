import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { Book } from '@/features/book/book'
import { BookItems } from '@/features/catalog/BookItems'
import type { CatalogView } from '@/features/catalog/catalog-view'
import { CatalogOptions } from '@/features/catalog/CatalogOptions'
import { CatalogSearch } from '@/features/catalog/CatalogSearch'
import FilterPanel from '@/features/catalog/FilterPanel'
import { FilterValues } from '@/features/catalog/FilterValues'
import { useMediaQuery } from '@/lib/use-media-query'
import { usePageTitle } from '@/lib/use-page-title'
import { cn } from '@/lib/utils'
import { BOOKS, newest, paths, seriesOf, type Series } from './data'
import { H2 } from './parts'

const SERIES = seriesOf(BOOKS)

/** `?seri=` memilih satu seri. Pencarian dan filter lain hanya tampil, tidak menyaring data contoh. */
export function Component() {
  usePageTitle('Katalog')
  const [search, setSearch] = useSearchParams()
  const hasPanel = useMediaQuery('(width >= 80rem)')
  const [view, setView] = useState<CatalogView>('grid')
  const chosen = SERIES.find(({ name }) => name === search.get('seri'))
  const select = (name?: string) => setSearch(name ? { seri: name } : {})
  const recent = newest(BOOKS)
  const books = chosen?.books.map(numbered) ?? [...recent, ...BOOKS.filter((book) => !recent.includes(book))]
  return (
    <>
      <h1 className="sr-only">Katalog</h1>
      <div className={cn(hasPanel && 'grid grid-cols-[minmax(0,1fr)_15rem] items-start gap-x-10')}>
        <div className="min-w-0">
          <div className="flex items-start gap-2">
            <CatalogSearch className="flex-1 md:max-w-md" value="" onChange={() => {}} />
            <CatalogOptions
              filters={hasPanel ? ['min_rating'] : ['min_rating', 'language', 'tag', 'author', 'publisher']}
              params={{ series: chosen?.name }}
              onChange={() => {}}
              view={view}
              onView={setView}
            />
          </div>
          {!hasPanel && <SeriesChips chosen={chosen?.name} onSelect={select} />}
          {chosen && <SeriesHeader series={chosen} />}
          <div className="mt-6">
            <BookItems books={books} view={view} />
          </div>
        </div>
        {hasPanel && (
          <aside
            aria-label="Filter"
            className="sticky top-4 grid max-h-[calc(100dvh-2rem)] gap-4 overflow-y-auto rounded-2xl [scrollbar-width:thin]"
          >
            <section
              aria-labelledby="filter-seri"
              className="rounded-2xl border bg-card px-4 py-3 text-card-foreground"
            >
              <div className="flex min-h-9 items-center justify-between gap-2">
                <h2 id="filter-seri" className="font-semibold">
                  Seri
                </h2>
                {chosen && (
                  <Button variant="link" className="px-0 dense:px-0" onClick={() => select()}>
                    Hapus <span className="sr-only">filter seri</span>
                  </Button>
                )}
              </div>
              <FilterValues
                collapsible
                name="series"
                selected={chosen ? [chosen.name] : []}
                onSelect={([name]) => select(name)}
              />
            </section>
            <FilterPanel params={{}} onChange={() => {}} />
          </aside>
        )}
      </div>
    </>
  )
}

/** Langsung terlihat di bawah kolom cari. Mengetuk yang sudah aktif melepasnya. */
const SeriesChips = (props: { chosen?: string; onSelect: (name?: string) => void }) => (
  <div className="mt-4">
    <h2 id="pilih-seri" className="mb-2 text-sm font-semibold">
      Seri
    </h2>
    <ToggleGroup
      type="single"
      spacing={2}
      aria-labelledby="pilih-seri"
      className="-mx-4 w-auto max-w-none overflow-x-auto px-4 [scrollbar-width:none] md:mx-0 md:px-0"
      value={props.chosen ?? ''}
      onValueChange={props.onSelect}
    >
      {SERIES.map(({ name, books }) => (
        <ToggleGroupItem
          key={name}
          value={name}
          className="rounded-full bg-secondary px-4 data-[state=on]:bg-foreground data-[state=on]:text-background"
        >
          {name}
          <span className="font-normal tabular-nums opacity-70">{books.length}</span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  </div>
)

function SeriesHeader({ series: { name, books, finished } }: { series: Series }) {
  const next = books.find((book) => book.progress?.status !== 'finished')
  return (
    <div className="mt-6 flex items-center justify-between gap-4">
      <div className="min-w-0">
        <h2 className={H2}>{name}</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          {finished} dari {books.length} buku selesai
        </p>
      </div>
      {next && (
        <Button asChild className="rounded-full">
          <Link to={paths.reader}>
            {next.progress ? 'Lanjutkan' : 'Mulai'} #{next.series_index}
          </Link>
        </Button>
      )}
    </div>
  )
}

/** Nomornya di judul: di sampul, tempatnya sudah dipakai tanda offline dan selesai. */
const numbered = (book: Book): Book => ({ ...book, title: `#${book.series_index} ${book.title}` })
