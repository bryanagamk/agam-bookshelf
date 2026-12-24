import { useQuery } from '@tanstack/react-query'
import { BookX, CloudAlert, Highlighter } from 'lucide-react'
import { useMemo, type ReactNode } from 'react'
import { Link, useLocation, useParams, useSearchParams } from 'react-router'
import { ApiError, errorMessage } from '@/api/errors'
import { BackLink } from '@/components/BackLink'
import { BookCover } from '@/components/BookCover'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { StatusMessage } from '@/components/StatusMessage'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { bookPath, readerPath } from '@/features/book/book'
import { bookQuery, type BookDetail } from '@/features/book/queries'
import { Notice } from '@/features/catalog/Notice'
import { openedFrom, originOf } from '@/lib/came-from-app'
import { usePageTitle } from '@/lib/use-page-title'
import { AnnotationRow, BookmarkRow } from './AnnotationRow'
import { count } from './format'
import { itemKey, type RowItem } from './groups'
import { annotationsPath, bookAnnotationsPath } from './params'
import { bookAnnotationsQuery, type BookAnnotations } from './queries'
import { TransferButtons } from './TransferButtons'

const isGone = (error: unknown) => error instanceof ApiError && error.status === 404

/** Semua anotasi user di satu buku. */
export function Component() {
  const { bookId = '' } = useParams()
  if (!/^[1-9]\d{0,14}$/.test(bookId)) return <NotFound />
  return <Page key={bookId} id={Number(bookId)} />
}

function Page({ id }: { id: number }) {
  const book = useQuery(bookQuery(id))
  const annotations = useQuery(bookAnnotationsQuery(id))
  if (isGone(book.error) || isGone(annotations.error)) return <NotFound />
  if (book.data && annotations.data) {
    return <Detail book={book.data} annotations={annotations.data} />
  }
  const error = (!book.data && book.error) || (!annotations.data && annotations.error)
  if (error) {
    return (
      <StatusMessage
        icon={CloudAlert}
        title="Anotasi gagal dimuat"
        description={errorMessage(error)}
      >
        <Button
          className="rounded-full"
          loading={book.isFetching || annotations.isFetching}
          onClick={() => {
            if (!book.data) void book.refetch()
            if (!annotations.data) void annotations.refetch()
          }}
        >
          Coba lagi
        </Button>
      </StatusMessage>
    )
  }
  return (
    <SkeletonGroup label="Memuat anotasi…" className="grid gap-6">
      <Skeleton className="h-9 w-28" />
      <div className="flex items-center gap-4">
        <Skeleton className="h-24 w-16 rounded-md" />
        <Skeleton className="h-8 w-60 max-w-full" />
      </div>
      <Skeleton className="h-12 max-w-md" />
      <Skeleton className="h-16 max-w-prose" />
    </SkeletonGroup>
  )
}

function Detail({ book, annotations }: { book: BookDetail; annotations: BookAnnotations }) {
  usePageTitle(`Anotasi: ${book.title}`)
  const fromBook = originOf(useLocation().state) === bookPath(book.id)
  const { bookmarks, highlights, page_notes } = annotations
  const isEmpty = bookmarks.length + highlights.length + page_notes.length === 0
  return (
    <>
      <div className="mb-4">
        {fromBook ? (
          <BackLink to={bookPath(book.id)}>Detail buku</BackLink>
        ) : (
          <BackLink to={annotationsPath}>Anotasi</BackLink>
        )}
      </div>
      <header className="mb-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-4 md:mb-8">
        <div className="flex min-w-0 items-center gap-4">
          <BookCover book={book} eager className="w-16 shrink-0 rounded-md" />
          <div className="min-w-0">
            <h1 className="line-clamp-3 text-xl font-bold tracking-tight break-words md:text-2xl">
              {book.title}
            </h1>
            <Link
              to={bookPath(book.id)}
              state={openedFrom(bookAnnotationsPath(book.id))}
              className="inline-flex min-h-11 items-center text-sm text-muted-foreground underline decoration-border decoration-1 underline-offset-4 hover:decoration-current dense:min-h-9"
            >
              Lihat detail buku
            </Link>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <TransferButtons bookId={book.id} canExport={!isEmpty} />
        </div>
      </header>
      {isEmpty ? (
        <Notice
          icon={Highlighter}
          title="Belum ada anotasi di buku ini"
          description="Beri bookmark, highlight, atau catatan saat membaca. Semuanya terkumpul di sini."
        >
          <Button asChild className="rounded-full">
            <Link to={readerPath(book.id)} state={openedFrom(bookAnnotationsPath(book.id))}>
              Baca buku
            </Link>
          </Button>
        </Notice>
      ) : (
        <Lists annotations={annotations} />
      )}
    </>
  )
}

const TABS = ['bookmark', 'highlight', 'note'] as const

function Lists({ annotations }: { annotations: BookAnnotations }) {
  const { bookmarks, highlights, page_notes } = annotations
  const [search, setSearch] = useSearchParams()
  const { state } = useLocation()
  /** Seperti jumlahnya: catatan halaman, dan highlight yang diberi catatan. Urut halaman. */
  const notes = useMemo(
    () =>
      [
        ...page_notes.map((note) => ({ page: note.page, item: { type: 'page_note', note } as const })),
        ...highlights
          .filter(({ note }) => note)
          .map((highlight) => ({
            page: highlight.page,
            item: { type: 'highlight', highlight } as const,
          })),
      ]
        .sort((a, b) => a.page - b.page)
        .map(({ item }): RowItem => item),
    [page_notes, highlights],
  )
  const sizes = { bookmark: bookmarks.length, highlight: highlights.length, note: notes.length }
  // Tanpa pilihan di alamatnya: yang pertama ada isinya.
  const tab =
    TABS.find((name) => name === search.get('tab')) ??
    TABS.find((name) => sizes[name] > 0) ??
    'bookmark'
  const { book_id } = annotations
  const from = bookAnnotationsPath(book_id)
  return (
    <Tabs
      value={tab}
      // Di alamat, supaya kembali dari reader membuka tab yang sama. `state` milik BackLink.
      onValueChange={(next) =>
        setSearch({ tab: next }, { replace: true, preventScrollReset: true, state })
      }
      className="max-w-3xl gap-4"
    >
      <TabsList className="w-full md:max-w-md">
        <Trigger value="bookmark" label="Bookmark" size={sizes.bookmark} />
        <Trigger value="highlight" label="Highlight" size={sizes.highlight} />
        <Trigger value="note" label="Catatan" size={sizes.note} />
      </TabsList>
      <List value="bookmark" empty="Belum ada bookmark di buku ini.">
        {bookmarks.map((bookmark) => (
          <BookmarkRow key={bookmark.id} bookmark={bookmark} from={from} />
        ))}
      </List>
      <List value="highlight" empty="Belum ada highlight di buku ini.">
        {highlights.map((highlight) => (
          <AnnotationRow
            key={highlight.id}
            bookId={book_id}
            item={{ type: 'highlight', highlight }}
            from={from}
          />
        ))}
      </List>
      <List value="note" empty="Belum ada catatan di buku ini.">
        {notes.map((item) => (
          <AnnotationRow key={itemKey(item)} bookId={book_id} item={item} from={from} />
        ))}
      </List>
    </Tabs>
  )
}

function Trigger({ value, label, size }: { value: string; label: string; size: number }) {
  return (
    <TabsTrigger value={value}>
      {label} <span className="font-normal text-muted-foreground tabular-nums">{count(size)}</span>
    </TabsTrigger>
  )
}

function List({ value, empty, children }: { value: string; empty: string; children: ReactNode[] }) {
  return (
    <TabsContent value={value}>
      {children.length > 0 ? (
        <ul className="-mx-2.5">{children}</ul>
      ) : (
        <p className="py-6 text-muted-foreground">{empty}</p>
      )}
    </TabsContent>
  )
}

function NotFound() {
  return (
    <StatusMessage
      icon={BookX}
      title="Buku tidak ditemukan"
      description="Buku ini mungkin sudah dihapus, begitu juga anotasinya."
    >
      <Button asChild className="rounded-full">
        <Link to={annotationsPath}>Kembali ke Anotasi</Link>
      </Button>
    </StatusMessage>
  )
}
