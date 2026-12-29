import { useInfiniteQuery } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, Pencil, SearchX, Trash2, Upload } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { errorMessage } from '@/api/errors'
import { BookCover } from '@/components/BookCover'
import { deferDialog } from '@/components/deferred-dialog'
import { LoadFailed } from '@/components/LoadFailed'
import { PageHeader } from '@/components/PageHeader'
import { PrivateMark } from '@/components/PrivateMark'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { toast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { bookPath, editPath } from '@/features/book/book'
import { MAX_SELECTED, useAllowDownload } from '@/features/book/bulk-queries'
import { CatalogSearch } from '@/features/catalog/CatalogSearch'
import { Notice } from '@/features/catalog/Notice'
import { openedFrom } from '@/lib/came-from-app'
import { useLoadMore } from '@/lib/use-load-more'
import { cn } from '@/lib/utils'
import { collectionPath, uploadPath } from './paths'
import { collectionQuery, readParams, type Book, type CollectionParams } from './books/queries'

const DeleteBooksDialog = deferDialog(() => import('./books/DeleteBooksDialog'))

const NONE: ReadonlySet<number> = new Set()
const date = new Intl.DateTimeFormat('id', { day: 'numeric', month: 'short', year: 'numeric' })
/** Kolom yang di ponsel hanya memakan tempat. */
const WIDE = 'max-md:hidden'

export function Component() {
  const [search, setSearch] = useSearchParams()
  const params = readParams(search)
  const query = useInfiniteQuery(collectionQuery(params))
  const { data, error, isFetching, hasNextPage, isPlaceholderData } = query
  const books = useMemo(() => {
    const items = data?.pages.flatMap((page) => page.items) ?? []
    return [...new Map(items.map((book) => [book.id, book])).values()]
  }, [data])

  const [marked, setMarked] = useState(NONE)
  // Hanya yang terlihat di tabel: buku yang tersembunyi tidak boleh ikut terhapus.
  const selected = books.filter(({ id }) => marked.has(id))
  const [collecting, setCollecting] = useState(false)

  function change(next: Partial<CollectionParams>, replace = false) {
    setMarked(NONE)
    const all = { ...params, ...next }
    setSearch(
      Object.entries(all).filter((entry): entry is [string, string] => Boolean(entry[1])),
      { replace, preventScrollReset: true },
    )
  }
  const mark = (ids: number[], on: boolean) =>
    setMarked((old) => {
      const next = new Set(old)
      for (const id of ids) if (on) next.add(id)
        else next.delete(id)
      return next
    })

  /** Juga buku yang belum tergulir ke layar. */
  async function markAll() {
    setCollecting(true)
    let result = await query.fetchNextPage()
    while (result.hasNextPage && !result.isError) result = await result.fetchNextPage()
    setCollecting(false)
    if (result.isError) {
      toast.error(`Belum semua buku dimuat. ${errorMessage(result.error)}`)
      return
    }
    mark(result.data?.pages.flatMap((page) => page.items.map(({ id }) => id)) ?? [], true)
  }

  const sentinel = useLoadMore(
    hasNextPage && !isFetching && !query.isFetchNextPageError,
    () => void query.fetchNextPage(),
  )

  return (
    <>
      <PageHeader
        title="Koleksi"
        description="Pembaca hanya bisa mengunduh buku yang Anda izinkan. Admin selalu bisa."
        actions={
          <Button asChild className="rounded-full">
            <Link to={uploadPath}>
              <Upload aria-hidden />
              Unggah buku
            </Link>
          </Button>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <CatalogSearch
          className="w-full md:max-w-sm md:flex-1"
          value={params.q ?? ''}
          onChange={(q) => change({ q }, true)}
        />
        <ToggleGroup
          type="single"
          variant="outline"
          aria-label="Izin unduhan"
          value={params.download ?? 'all'}
          onValueChange={(next) => {
            // Menekan pilihan yang sudah aktif mengirim teks kosong.
            if (next) change({ download: next === 'all' ? undefined : (next as 'yes' | 'no') })
          }}
        >
          <ToggleGroupItem value="all">Semua</ToggleGroupItem>
          <ToggleGroupItem value="yes">Bisa diunduh</ToggleGroupItem>
          <ToggleGroupItem value="no">Hanya baca</ToggleGroupItem>
        </ToggleGroup>
      </div>

      {!data && error ? (
        <LoadFailed
          title="Buku gagal dimuat"
          error={error}
          isFetching={isFetching}
          onRetry={() => void query.refetch()}
        />
      ) : !data ? (
        <SkeletonGroup label="Memuat buku…" className="space-y-3">
          {[0, 1, 2, 3].map((index) => (
            <Skeleton key={index} className="h-16 w-full" />
          ))}
        </SkeletonGroup>
      ) : books.length === 0 ? (
        <Notice
          icon={SearchX}
          title="Tidak ada buku"
          description={
            params.q || params.download
              ? 'Tidak ada buku yang cocok dengan pencarian atau filter ini.'
              : 'Unggah PDF pertama untuk mulai mengisi koleksi.'
          }
        />
      ) : (
        <div
          aria-busy={isPlaceholderData}
          className={cn('transition-opacity', isPlaceholderData && 'opacity-60')}
        >
          <Selection
            books={selected}
            onClear={() => setMarked(NONE)}
            more={
              hasNextPage &&
              selected.length === books.length && (
                <Button variant="link" loading={collecting} onClick={() => void markAll()}>
                  Pilih semua, juga yang belum dimuat
                </Button>
              )
            }
          />
          <BookTable
            books={books}
            marked={marked}
            onMark={mark}
            sort={params.sort ?? (params.q ? undefined : 'newest')}
            onSort={(sort) => change({ sort })}
          />
          {query.isFetchNextPageError ? (
            <div className="mt-6 grid justify-items-center gap-3 text-center text-sm">
              <p role="alert">Buku berikutnya gagal dimuat. {errorMessage(error)}</p>
              <Button
                variant="secondary"
                className="rounded-full"
                loading={isFetching}
                onClick={() => void query.refetch()}
              >
                Coba lagi
              </Button>
            </div>
          ) : (
            hasNextPage && (
              <div ref={sentinel} className="mt-3">
                <SkeletonGroup label="Memuat buku berikutnya…">
                  <Skeleton className="h-16 w-full" />
                </SkeletonGroup>
              </div>
            )
          )}
        </div>
      )}
    </>
  )
}

/** Tetap terlihat saat menggulir, supaya jumlah yang dipilih selalu jelas. */
function Selection({
  books,
  onClear,
  more,
}: {
  books: Book[]
  onClear: () => void
  more: ReactNode
}) {
  const allow = useAllowDownload()
  const [deleting, setDeleting] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const count = books.length
  // Dibatalkan selagi dialognya dimuat: pilihan berikutnya jangan langsung membukanya.
  if (count === 0 && deleting) setDeleting(false)
  const tooMany = count > MAX_SELECTED
  const setAllowed = (allowed: boolean) =>
    allow.mutate({ ids: books.map(({ id }) => id), allowed }, { onSuccess: onClear })
  return (
    <>
      <p role="status" className="sr-only">
        {count > 0 && `${count} buku dipilih`}
      </p>
      {count > 0 && (
        <div
          role="group"
          aria-label="Tindakan untuk buku yang dipilih"
          className="sticky top-14 z-20 mb-2 flex flex-wrap items-center gap-2 rounded-xl border bg-card p-2 pl-4 shadow-sm md:top-2"
        >
          <span className="mr-auto text-sm font-semibold">{count} dipilih</span>
          {more}
          {tooMany && (
            <span className="text-sm text-destructive">
              Paling banyak {MAX_SELECTED.toLocaleString('id')} buku sekaligus.
            </span>
          )}
          <Button variant="ghost" onClick={onClear}>
            Batal pilih
          </Button>
          <Button
            variant="destructive"
            disabled={tooMany || allow.isPending}
            onClick={() => {
              setAttempt((old) => old + 1)
              setDeleting(true)
            }}
          >
            <Trash2 aria-hidden />
            Hapus…
          </Button>
          <Button
            variant="secondary"
            className="max-md:flex-1 max-md:px-2"
            disabled={tooMany || allow.isPending}
            onClick={() => setAllowed(true)}
          >
            Izinkan unduhan
          </Button>
          <Button
            variant="secondary"
            className="max-md:flex-1 max-md:px-2"
            disabled={tooMany || allow.isPending}
            onClick={() => setAllowed(false)}
          >
            Matikan unduhan
          </Button>
        </div>
      )}
      {count > 0 && (
        <DeleteBooksDialog
          books={books}
          attempt={attempt}
          open={deleting}
          onClose={() => setDeleting(false)}
          onDeleted={onClear}
        />
      )}
    </>
  )
}

function BookTable({
  books,
  marked,
  onMark,
  sort,
  onSort,
}: {
  books: Book[]
  marked: ReadonlySet<number>
  onMark: (ids: number[], on: boolean) => void
  sort?: CollectionParams['sort']
  onSort: (sort: CollectionParams['sort']) => void
}) {
  const count = books.filter(({ id }) => marked.has(id)).length
  const all = count === books.length
  return (
    <Table aria-label="Koleksi buku">
      <TableHeader>
        <TableRow>
          <TableHead className="w-8">
            <Checkbox
              aria-label="Pilih semua buku di tabel"
              checked={all || (count > 0 && 'indeterminate')}
              onCheckedChange={() =>
                onMark(
                  books.map(({ id }) => id),
                  !all,
                )
              }
            />
          </TableHead>
          <TableHead aria-sort={sort === 'title' ? 'ascending' : undefined}>
            <SortButton active={sort === 'title'} icon={ArrowUp} onClick={() => onSort('title')}>
              Judul
            </SortButton>
          </TableHead>
          <TableHead className={cn(WIDE, 'text-right')}>Halaman</TableHead>
          <TableHead className={WIDE} aria-sort={sort === 'newest' ? 'descending' : undefined}>
            <SortButton active={sort === 'newest'} icon={ArrowDown} onClick={() => onSort('newest')}>
              Ditambahkan
            </SortButton>
          </TableHead>
          <TableHead>Unduhan</TableHead>
          <TableHead className={WIDE}>
            <span className="sr-only">Edit</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {books.map((book) => (
          <BookRow key={book.id} book={book} isMarked={marked.has(book.id)} onMark={onMark} />
        ))}
      </TableBody>
    </Table>
  )
}

function SortButton({
  active,
  icon: Icon,
  onClick,
  children,
}: {
  active: boolean
  icon: typeof ArrowUp
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Button variant="ghost" className="-ml-3 px-3" onClick={onClick}>
      {children}
      <Icon aria-hidden className={cn(!active && 'invisible')} />
    </Button>
  )
}

function BookRow({
  book,
  isMarked,
  onMark,
}: {
  book: Book
  isMarked: boolean
  onMark: (ids: number[], on: boolean) => void
}) {
  const allow = useAllowDownload()
  // Pilihannya langsung terlihat, dan kembali ke semula bila gagal disimpan.
  const allowed = allow.isPending ? allow.variables.allowed : book.download_allowed
  return (
    <TableRow data-state={isMarked ? 'selected' : undefined}>
      <TableCell>
        <Checkbox
          aria-label={`Pilih ${book.title}`}
          checked={isMarked}
          onCheckedChange={(on) => onMark([book.id], on === true)}
        />
      </TableCell>
      {/* `max-w-0`: judul panjang terpotong, tidak melebarkan tabel. */}
      <TableCell className="w-full max-w-0">
        <div className="flex items-center gap-3">
          <BookCover book={book} className="w-9 shrink-0 rounded-sm" />
          <div className="min-w-0">
            <Link
              to={bookPath(book.id)}
              state={openedFrom(collectionPath)}
              title={book.title}
              className="block truncate font-semibold hover:underline"
            >
              {book.title}
            </Link>
            <p className="flex items-center gap-2 overflow-x-clip text-muted-foreground">
              {book.is_private && <PrivateMark />}
              <span className="truncate">{book.authors.join(', ')}</span>
            </p>
          </div>
        </div>
      </TableCell>
      <TableCell className={cn(WIDE, 'text-right tabular-nums')}>{book.page_count}</TableCell>
      <TableCell className={cn(WIDE, 'text-muted-foreground')}>
        {date.format(new Date(book.created_at))}
      </TableCell>
      <TableCell>
        <Switch
          aria-label={`Izinkan unduhan ${book.title}`}
          checked={allowed}
          disabled={allow.isPending}
          onCheckedChange={(next) => allow.mutate({ ids: [book.id], allowed: next })}
        />
      </TableCell>
      <TableCell className={WIDE}>
        <Button asChild variant="ghost" size="icon" className="rounded-full">
          <Link to={editPath(book.id)} state={openedFrom(collectionPath)} aria-label={`Edit ${book.title}`}>
            <Pencil aria-hidden />
          </Link>
        </Button>
      </TableCell>
    </TableRow>
  )
}
