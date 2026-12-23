import { useQuery } from '@tanstack/react-query'
import { BookX, CloudAlert } from 'lucide-react'
import { Fragment, lazy, Suspense, useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router'
import { ApiError, errorMessage } from '@/api/errors'
import { BackLink } from '@/components/BackLink'
import { BookCover } from '@/components/BookCover'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { StatusMessage } from '@/components/StatusMessage'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useCurrentUser } from '@/features/auth/current-user'
import { usePageTitle } from '@/lib/use-page-title'
import { cn } from '@/lib/utils'
import { bookQuery, type BookDetail } from './queries'
import { DownloadButton, ReadButton, StatusControl } from './ReadingControls'

/** Pembaca biasa tidak pernah membutuhkannya. */
const AdminMenu = lazy(() => import('./AdminMenu'))

const LAYOUT =
  'grid gap-x-12 gap-y-7 md:grid-cols-[14rem_minmax(0,1fr)] lg:grid-cols-[17rem_minmax(0,1fr)]'
const COVER = 'mx-auto w-48 rounded-lg md:w-full'

export function Component() {
  const { bookId = '' } = useParams()
  if (!/^[1-9]\d{0,14}$/.test(bookId)) return <NotFound />
  return <Book key={bookId} id={Number(bookId)} />
}

function Book({ id }: { id: number }) {
  const { data: book, error, isFetching, refetch } = useQuery(bookQuery(id))
  // Juga bila bukunya dihapus selagi halaman ini terbuka.
  if (error instanceof ApiError && error.status === 404) return <NotFound />
  if (book) return <Detail book={book} />
  if (error) {
    return (
      <StatusMessage icon={CloudAlert} title="Buku gagal dimuat" description={errorMessage(error)}>
        <div className="flex flex-wrap justify-center gap-2">
          <Button className="rounded-full" loading={isFetching} onClick={() => void refetch()}>
            Coba lagi
          </Button>
          <ToCatalog variant="secondary" />
        </div>
      </StatusMessage>
    )
  }
  return <Loading />
}

function Detail({ book }: { book: BookDetail }) {
  usePageTitle(book.title)
  const isAdmin = useCurrentUser().data?.role === 'admin'
  return (
    <article>
      <Back />
      <div className={LAYOUT}>
        <BookCover book={book} eager className={COVER} />
        <div className="min-w-0 max-md:text-center">
          <h1
            className={cn(
              'leading-tight font-bold tracking-tight text-balance break-words',
              book.title.length > 90 ? 'text-xl md:text-2xl' : 'text-2xl md:text-3xl lg:text-4xl',
            )}
          >
            {book.title}
          </h1>
          {book.authors.length > 0 && (
            <p className="mt-2 break-words text-muted-foreground md:text-lg">
              <CatalogLinks filter="author" values={book.authors} />
            </p>
          )}
          <div className="mx-auto mt-6 grid max-w-sm gap-4 md:mx-0">
            <StatusControl book={book} />
            <div className="flex gap-2">
              <ReadButton book={book} />
              <DownloadButton book={book} />
              {isAdmin && (
                <Suspense fallback={<Skeleton className="size-12 rounded-full dense:size-11" />}>
                  <AdminMenu book={book} />
                </Suspense>
              )}
            </div>
          </div>
          <Description text={book.description.trim()} />
          <Facts book={book} />
        </div>
      </div>
    </article>
  )
}

const Back = () => (
  <div className="mb-4 md:mb-6">
    <BackLink to="/">Katalog</BackLink>
  </div>
)

function CatalogLinks({
  filter,
  values,
}: {
  filter: 'author' | 'tag' | 'series'
  values: string[]
}) {
  return values.map((value, index) => (
    <Fragment key={value}>
      {index > 0 && ', '}
      <Link
        to={`/?${new URLSearchParams({ [filter]: value }).toString()}`}
        className="underline decoration-border decoration-1 underline-offset-4 hover:decoration-current"
      >
        {value}
      </Link>
    </Fragment>
  ))
}

/** Kira-kira lebih dari enam baris di layar lebar. */
const isLong = (text: string) => text.length > 600 || text.split('\n').length > 8

function Description({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  if (!text) return null
  return (
    <div className="mt-8 max-w-prose max-md:text-left">
      <p
        id="deskripsi"
        className={cn(
          'leading-relaxed text-pretty break-words whitespace-pre-line',
          isLong(text) && !open && 'line-clamp-6',
        )}
      >
        {/* Terlipat: baris kosong antarparagraf hanya memakan tempat. */}
        {isLong(text) && !open ? text.replace(/\n\s*/g, '\n') : text}
      </p>
      {isLong(text) && (
        <Button
          variant="link"
          className="px-0 dense:px-0"
          aria-expanded={open}
          aria-controls="deskripsi"
          onClick={() => setOpen(!open)}
        >
          {open ? 'Lebih sedikit' : 'Selengkapnya'}
        </Button>
      )}
    </div>
  )
}

const languages = new Intl.DisplayNames('id', { type: 'language', fallback: 'none' })

function languageName(code: string): string | undefined {
  try {
    return languages.of(code)
  } catch {
    return undefined // bukan kode bahasa
  }
}

const megabytes = new Intl.NumberFormat('id', { maximumFractionDigits: 1 })

/** Hanya yang diketahui; tidak ada baris kosong. */
function Facts({ book }: { book: BookDetail }) {
  const { bookmarks, highlights, notes } = book.my_annotation_counts
  const marks = [
    highlights > 0 && `${highlights} highlight`,
    notes > 0 && `${notes} catatan`,
    bookmarks > 0 && `${bookmarks} bookmark`,
  ].filter(Boolean)
  const number = book.series_index === null ? '' : ` #${book.series_index}`
  const facts: [string, ReactNode][] = [
    ['Halaman', book.page_count > 0 && book.page_count],
    [
      'Seri',
      book.series && (
        <>
          <CatalogLinks filter="series" values={[book.series]} />
          {number}
        </>
      ),
    ],
    ['Terbit', book.published_year],
    ['Penerbit', book.publisher],
    ['Bahasa', book.language && languageName(book.language)],
    ['ISBN', book.isbn],
    ['Ukuran PDF', `${megabytes.format(Math.max(0.1, book.file_size_bytes / 1024 / 1024))} MB`],
    ['Tag', book.tags.length > 0 && <CatalogLinks filter="tag" values={book.tags} />],
    ['Yang Anda tandai', marks.join(', ')],
  ]
  return (
    <dl className="mt-6 flex flex-wrap gap-x-8 gap-y-4 text-sm max-md:text-left">
      {facts.map(
        ([label, value]) =>
          value && (
            <div key={label} className="min-w-0">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="mt-0.5 leading-relaxed font-medium break-words">{value}</dd>
            </div>
          ),
      )}
    </dl>
  )
}

function Loading() {
  return (
    <>
      <Back />
      <SkeletonGroup label="Memuat buku…" className={LAYOUT}>
        <Skeleton className={cn(COVER, 'aspect-2/3')} />
        <div className="max-md:grid max-md:justify-items-center">
          <Skeleton className="h-9 w-72 max-w-full" />
          <Skeleton className="mt-3 h-5 w-40" />
          <Skeleton className="mt-8 h-9 w-36 rounded-full" />
          <Skeleton className="mt-4 h-12 w-full max-w-sm rounded-full" />
        </div>
      </SkeletonGroup>
    </>
  )
}

function ToCatalog({ variant }: { variant?: 'secondary' }) {
  return (
    <Button asChild variant={variant} className="rounded-full">
      <Link to="/">Kembali ke katalog</Link>
    </Button>
  )
}

function NotFound() {
  return (
    <StatusMessage
      icon={BookX}
      title="Buku tidak ditemukan"
      description="Buku ini mungkin sudah dihapus."
    >
      <ToCatalog />
    </StatusMessage>
  )
}
