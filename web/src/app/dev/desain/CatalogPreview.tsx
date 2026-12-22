import { BookOpen, Check, SearchX, SlidersHorizontal, Upload, X } from 'lucide-react'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { BottomSheet } from '@/components/BottomSheet'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { TextField } from '@/components/TextField'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useIsMobile } from '@/lib/use-media-query'
import { usePageTitle } from '@/lib/use-page-title'
import {
  bookPath,
  BOOKS,
  percent,
  readerPath,
  statusOf,
  TAGS,
  type SampleBook,
  type Status,
} from './data'
import { Cover } from './sampul'

const STATUSES: { value: Status | 'all'; label: string }[] = [
  { value: 'all', label: 'Semua' },
  { value: 'reading', label: 'Sedang dibaca' },
  { value: 'unread', label: 'Belum dibaca' },
  { value: 'finished', label: 'Selesai' },
]
const SORTS = [
  { value: 'recent', label: 'Terakhir dibaca' },
  { value: 'title', label: 'Judul A–Z' },
  { value: 'year', label: 'Tahun terbit' },
]

/** `?keadaan=kosong` dan `?keadaan=memuat` menampilkan dua keadaan yang jarang terlihat. */
export function Component() {
  usePageTitle('Katalog')
  const state = useSearchParams()[0].get('keadaan')
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<Status | 'all'>('all')
  const [sort, setSort] = useState('recent')
  const [tag, setTag] = useState('')

  const needle = query.trim().toLowerCase()
  const shown = BOOKS.filter(
    (item) =>
      (status === 'all' || statusOf(item) === status) &&
      (!tag || item.tags.includes(tag)) &&
      `${item.title} ${item.authors.join(' ')}`.toLowerCase().includes(needle),
  )
  if (sort === 'title') shown.sort((a, b) => a.title.localeCompare(b.title, 'id'))
  if (sort === 'year') shown.sort((a, b) => b.year - a.year)
  const filtering = needle !== '' || status !== 'all' || tag !== ''
  const reset = () => {
    setQuery('')
    setStatus('all')
    setTag('')
  }

  if (state === 'kosong') return <EmptyLibrary />
  return (
    <>
      <h1 className="sr-only">Katalog</h1>
      {state === 'memuat' ? (
        <LoadingCatalog />
      ) : (
        <>
          {!filtering && <ContinueReading />}
          <section aria-label="Semua buku">
            <div className="flex items-start gap-2">
              <TextField
                label="Cari buku"
                hideLabel
                type="search"
                enterKeyHint="search"
                placeholder="Cari judul atau penulis"
                className="agam-search flex-1 md:max-w-md"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              <Filters sort={sort} onSort={setSort} tag={tag} onTag={setTag} />
            </div>
            <ToggleGroup
              type="single"
              spacing={2}
              aria-label="Status baca"
              className="-mx-4 mt-3 w-auto max-w-none overflow-x-auto px-4 [scrollbar-width:none] md:mx-0 md:px-0"
              value={status}
              onValueChange={(next) => next && setStatus(next as Status | 'all')}
            >
              {STATUSES.map(({ value, label }) => (
                <ToggleGroupItem
                  key={value}
                  value={value}
                  className="rounded-full bg-secondary px-4 data-[state=on]:bg-foreground data-[state=on]:text-background"
                >
                  {label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            {tag && (
              <Button variant="ghost" size="sm" className="mt-2 -ml-2" onClick={() => setTag('')}>
                Tag: {tag}
                <X aria-hidden />
                <span className="sr-only">Hapus filter</span>
              </Button>
            )}
            <p role="status" className="sr-only">
              {shown.length} buku
            </p>
            {shown.length > 0 ? (
              <BookGrid books={shown} />
            ) : (
              <NoMatch query={query.trim()} onReset={reset} />
            )}
          </section>
        </>
      )}
    </>
  )
}

function ContinueReading() {
  const [current, ...others] = BOOKS.filter((item) => statusOf(item) === 'reading')
  return (
    <section aria-labelledby="lanjutkan" className="mb-9 md:mb-12">
      <h2 id="lanjutkan" className="mb-4 text-xl font-bold tracking-tight">
        Lanjutkan membaca
      </h2>
      <div className="grid gap-x-10 gap-y-5 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Link
          to={readerPath()}
          className="group flex items-center gap-5 rounded-lg outline-offset-8"
        >
          <Cover design={current.cover} className="w-28 shrink-0 md:w-36" />
          <span className="min-w-0 flex-1">
            <span className="line-clamp-3 text-lg leading-snug font-semibold group-hover:underline md:text-2xl">
              {current.title}
            </span>
            <span className="mt-1 block text-muted-foreground">{current.authors.join(', ')}</span>
            <ReadingProgress book={current} className="mt-5" />
            <span className="mt-1.5 block text-sm text-muted-foreground">
              Halaman {current.page} dari {current.pages}
            </span>
          </span>
        </Link>
        <ul className="grid content-center gap-4 sm:grid-cols-2 md:grid-cols-1">
          {others.map((item) => (
            <li key={item.id}>
              <Link
                to={bookPath(item.id)}
                className="group flex items-center gap-4 rounded-lg outline-offset-4"
              >
                <Cover design={item.cover} className="w-12 shrink-0 rounded-sm" />
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-1 font-medium group-hover:underline">
                    {item.title}
                  </span>
                  <ReadingProgress book={item} className="mt-2" />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}

function ReadingProgress({ book, className }: { book: SampleBook; className?: string }) {
  return (
    <span className={`flex items-center gap-3 text-sm ${className}`}>
      <Progress value={percent(book)} aria-label="Progres baca" className="h-1 max-w-72" />
      <span className="font-medium tabular-nums">{percent(book)}%</span>
    </span>
  )
}

function BookGrid({ books }: { books: SampleBook[] }) {
  return (
    <ul className={GRID}>
      {books.map((item) => (
        <li key={item.id}>
          <Link to={bookPath(item.id)} className="group block rounded-md outline-offset-4">
            <span className="relative block">
              <Cover
                design={item.cover}
                className="transition-transform duration-200 group-hover:-translate-y-1 motion-reduce:transform-none"
              />
              {statusOf(item) === 'finished' && (
                <span className="absolute right-2 bottom-2 z-1 grid size-6 place-items-center rounded-full bg-primary text-primary-foreground shadow-sm">
                  <Check aria-hidden className="size-4" strokeWidth={3} />
                  <span className="sr-only">Selesai dibaca</span>
                </span>
              )}
            </span>
            {statusOf(item) === 'reading' && (
              <Progress value={percent(item)} aria-label="Progres baca" className="mt-2.5 h-1" />
            )}
            <span className="mt-2.5 line-clamp-2 text-sm leading-snug font-semibold">
              {item.title}
            </span>
            <span className="mt-0.5 line-clamp-1 text-[0.8125rem] text-muted-foreground">
              {item.authors.join(', ')}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  )
}
const GRID =
  'mt-6 grid grid-cols-2 gap-x-5 gap-y-7 min-[26rem]:gap-x-6 sm:grid-cols-3 sm:gap-x-7 lg:grid-cols-4 xl:grid-cols-5 xl:gap-x-8 xl:gap-y-10'

interface FiltersProps {
  sort: string
  onSort: (sort: string) => void
  tag: string
  onTag: (tag: string) => void
}

function Filters(props: FiltersProps) {
  const [open, setOpen] = useState(false)
  const mobile = useIsMobile()
  const trigger = (
    <Button
      variant="secondary"
      size="icon"
      className="relative size-12 rounded-full dense:size-12"
      aria-label={`Urutkan dan saring${props.tag ? ', 1 filter aktif' : ''}`}
      onClick={mobile ? () => setOpen(true) : undefined}
    >
      <SlidersHorizontal aria-hidden className="size-5" />
      {props.tag && (
        <span className="absolute top-2.5 right-2.5 size-2 rounded-full bg-primary ring-2 ring-secondary" />
      )}
    </Button>
  )
  if (mobile) {
    return (
      <>
        {trigger}
        <BottomSheet open={open} onClose={() => setOpen(false)} title="Urutkan dan saring">
          <div className="overflow-y-auto px-5 pt-1 pb-6">
            <FilterFields {...props} />
          </div>
        </BottomSheet>
      </>
    )
  }
  return (
    <Popover>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="end" aria-label="Urutkan dan saring" className="w-80">
        <FilterFields {...props} />
      </PopoverContent>
    </Popover>
  )
}

function FilterFields({ sort, onSort, tag, onTag }: FiltersProps) {
  return (
    <div className="grid gap-6">
      <Choices
        label="Urutkan"
        options={SORTS}
        value={sort}
        onChange={(next) => next && onSort(next)}
      />
      <Choices
        label="Tag"
        options={TAGS.map((name) => ({ value: name, label: name }))}
        value={tag}
        onChange={onTag}
      />
    </div>
  )
}

function Choices(props: {
  label: string
  options: { value: string; label: string }[]
  value: string
  onChange: (value: string) => void
}) {
  return (
    <div>
      <h3 className="mb-2.5 text-sm font-semibold">{props.label}</h3>
      <ToggleGroup
        type="single"
        spacing={2}
        aria-label={props.label}
        className="w-full flex-wrap"
        value={props.value}
        onValueChange={props.onChange}
      >
        {props.options.map(({ value, label }) => (
          <ToggleGroupItem
            key={value}
            value={value}
            className="rounded-full bg-secondary px-4 data-[state=on]:bg-foreground data-[state=on]:text-background"
          >
            {label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  )
}

function NoMatch({ query, onReset }: { query: string; onReset: () => void }) {
  return (
    <Empty className="py-16">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <SearchX aria-hidden />
        </EmptyMedia>
        <EmptyTitle>Tidak ada buku yang cocok</EmptyTitle>
        <EmptyDescription className="break-words">
          {query
            ? `Tidak ada judul atau penulis yang memuat “${query}”.`
            : 'Tidak ada buku dengan filter ini.'}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="secondary" onClick={onReset}>
          Tampilkan semua buku
        </Button>
      </EmptyContent>
    </Empty>
  )
}

function EmptyLibrary() {
  return (
    <Empty className="min-h-[60dvh]">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <BookOpen aria-hidden />
        </EmptyMedia>
        <EmptyTitle>
          <h1>Perpustakaan masih kosong</h1>
        </EmptyTitle>
        <EmptyDescription>
          Unggah PDF pertama, lalu seluruh keluarga bisa membacanya dari sini.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button asChild>
          <Link to="/admin/upload">
            <Upload aria-hidden />
            Unggah buku
          </Link>
        </Button>
      </EmptyContent>
    </Empty>
  )
}

function LoadingCatalog() {
  return (
    <SkeletonGroup label="Memuat katalog…">
      <Skeleton className="mb-4 h-7 w-52" />
      <div className="mb-10 flex items-center gap-5">
        <Skeleton className="aspect-2/3 w-28 rounded-md md:w-36" />
        <div className="flex-1">
          <Skeleton className="h-5 w-4/5 max-w-80" />
          <Skeleton className="mt-3 h-4 w-2/5 max-w-40" />
          <Skeleton className="mt-6 h-1 w-full max-w-72" />
        </div>
      </div>
      <Skeleton className="h-12 max-w-md rounded-full" />
      <div className={GRID}>
        {Array.from({ length: 10 }, (_, index) => (
          <div key={index}>
            <Skeleton className="aspect-2/3 rounded-md" />
            <Skeleton className="mt-3 h-4 w-4/5" />
            <Skeleton className="mt-2 h-3 w-1/2" />
          </div>
        ))}
      </div>
    </SkeletonGroup>
  )
}
