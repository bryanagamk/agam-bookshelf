import { useQuery } from '@tanstack/react-query'
import { BookX, Ellipsis, FolderPlus } from 'lucide-react'
import { lazy, Suspense, useState, type ReactNode } from 'react'
import { Link, useLocation, useParams } from 'react-router'
import { ApiError, networkError } from '@/api/errors'
import { BackLink } from '@/components/BackLink'
import { BookCover } from '@/components/BookCover'
import { deferMenu } from '@/components/deferred'
import { LoadFailed } from '@/components/LoadFailed'
import { PrivateMark } from '@/components/PrivateMark'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { StatusMessage } from '@/components/StatusMessage'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { collectionPath, isUserPath, uploadPath } from '@/features/admin/paths'
import { BookAnnotations } from '@/features/annotations-page/BookAnnotations'
import { bookAnnotationsPath } from '@/features/annotations-page/params'
import { useCurrentUser } from '@/features/auth/current-user'
import { canUpload } from '@/features/auth/roles'
import { useOffline } from '@/features/auth/use-offline'
import type { FilterName } from '@/features/catalog/catalog-params'
import { catalogPath, catalogWith } from '@/features/catalog/catalog-path'
import { asBook, isComplete, useOfflineBooks } from '@/features/offline/library'
import { savedIds } from '@/features/offline/saved'
import { OFFLINE_SHELF } from '@/features/offline/shelf'
import { Unreadable } from '@/features/offline/Unreadable'
import { BookReviews } from '@/features/reviews/BookReviews'
import { MY_BOOKS, MY_BOOKS_SHELF } from '@/features/shelves/my-books'
import { shelfPath, shelvesQuery } from '@/features/shelves/queries'
import { ShelfMenu } from '@/features/shelves/ShelfMenu'
import { openedFrom, originOf } from '@/lib/came-from-app'
import { usePageTitle } from '@/lib/use-page-title'
import { cn } from '@/lib/utils'
import { bookPath, seriesNumber } from './book'
import { languageName } from './language'
import { bookQuery, type BookDetail } from './queries'
import { DownloadButton, ReadButton, RestartButton, StatusControl } from './ReadingControls'

/** Pembaca biasa tidak pernah membutuhkannya. */
const AdminMenu = deferMenu(async () => (await import('./AdminMenu')).AdminMenu, {
  className: 'w-44',
  align: 'end',
})

/** Tanpa ini bukunya tetap bisa dibaca. */
const OfflineButton = lazy(() =>
  import('@/features/offline/OfflineButton').then(
    ({ OfflineButton }) => ({ default: OfflineButton }),
    () => ({ default: () => null }),
  ),
)

const LAYOUT =
  'grid gap-x-12 gap-y-7 md:grid-cols-[14rem_minmax(0,1fr)] lg:grid-cols-[17rem_minmax(0,1fr)]'
const COVER = 'mx-auto w-48 rounded-lg md:w-full'

export function Component() {
  const { bookId = '' } = useParams()
  if (!/^[1-9]\d{0,14}$/.test(bookId)) return <NotFound />
  return <Book key={bookId} id={Number(bookId)} />
}

function Book({ id }: { id: number }) {
  const isOffline = useOffline()
  const user = useCurrentUser().data?.id
  const isSaved = savedIds(user).has(id)
  const { data: book, error, isFetching, refetch } = useQuery(bookQuery(id))
  const isUnreachable = error instanceof ApiError && (error.status === 0 || error.status >= 500)
  const failed = (
    <LoadFailed
      page
      title="Buku gagal dimuat"
      error={error ?? networkError()}
      isFetching={isFetching}
      onRetry={() => void refetch()}
    >
      <ToCatalog variant="secondary" />
    </LoadFailed>
  )
  if (isSaved && (isOffline || (!book && isUnreachable)))
    return <OfflineDetail id={id} user={user} missing={failed} />
  // Juga bila bukunya dihapus selagi halaman ini terbuka.
  if (error instanceof ApiError && error.status === 404) return <NotFound />
  if (book) return <Detail book={book} />
  return error ? failed : <Loading id={id} />
}

/** `missing`: ternyata tidak ada di perangkat, yang tidak berarti sudah dihapus dari perpustakaan. */
function OfflineDetail({
  id,
  user,
  missing,
}: {
  id: number
  user: number | undefined
  missing: ReactNode
}) {
  const books = useOfflineBooks(user)
  if (books === 'unreadable')
    return (
      <Unreadable page user={user!}>
        <ToCatalog variant="secondary" />
      </Unreadable>
    )
  const book = books?.find((other) => other.id === id && isComplete(other))
  if (book) return <Detail book={asBook(book)} offline />
  return books ? missing : <Loading id={id} />
}

/** `offline`: dari salinan di perangkat, tanpa semua yang butuh internet. */
function Detail({ book, offline = false }: { book: BookDetail; offline?: boolean }) {
  usePageTitle(book.title)
  return (
    <article>
      <Back id={book.id} />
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
            <ul
              aria-label="Penulis"
              className="mt-1 flex flex-wrap gap-x-5 text-muted-foreground max-md:justify-center md:text-lg"
            >
              {book.authors.map((author) => (
                <li key={author} className="min-w-0">
                  {offline ? (
                    <span className="inline-flex min-h-11 items-center break-words">{author}</span>
                  ) : (
                    <Link
                      to={catalogWith('author', author)}
                      className={cn(LINK, 'inline-flex min-h-11 items-center break-words')}
                    >
                      {author}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          )}
          {book.is_private && <Access />}
          <div className="mx-auto mt-6 grid max-w-sm gap-4 md:mx-0">
            {!offline && <StatusControl book={book} />}
            {/* Tombol kecilnya pindah bersama ke baris berikut bila tulisan tombol utama tidak muat. */}
            <div className="flex flex-wrap justify-center gap-2">
              <ReadButton book={book} />
              {!offline && (
                <div className="flex gap-2">
                  <ShelfMenu book={book}>
                    <Button
                      variant="secondary"
                      size="icon"
                      className="size-12 rounded-full dense:size-11"
                      aria-label="Simpan ke rak"
                      title="Simpan ke rak"
                    >
                      <FolderPlus aria-hidden className="size-5" />
                    </Button>
                  </ShelfMenu>
                  <DownloadButton book={book} />
                  {book.can_edit && (
                    <AdminMenu book={book}>
                      <Button
                        variant="secondary"
                        size="icon"
                        className="size-12 rounded-full dense:size-11"
                        aria-label="Kelola buku"
                      >
                        <Ellipsis aria-hidden className="size-5" />
                      </Button>
                    </AdminMenu>
                  )}
                </div>
              )}
            </div>
            {!offline && <RestartButton book={book} />}
            <div className="min-h-11 dense:min-h-9">
              <Suspense>
                <OfflineButton book={book} />
              </Suspense>
            </div>
          </div>
          <Description text={book.description.trim()} />
          {offline ? (
            <p className="mt-8 text-sm text-muted-foreground">
              Rincian, rak, dan ulasan buku ini butuh internet.
            </p>
          ) : (
            <>
              <Facts book={book} />
              <Tags tags={book.tags} />
              <BookAnnotations book={book} />
            </>
          )}
        </div>
      </div>
      {!offline && <BookReviews bookId={book.id} className={LAYOUT} />}
    </article>
  )
}

/** Pembaca yang bukan admin hanya bisa melihat buku privat unggahannya sendiri. */
function Access() {
  const isAdmin = useCurrentUser().data?.role === 'admin'
  return (
    <p className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-muted-foreground max-md:justify-center">
      <PrivateMark />
      Hanya terlihat oleh {isAdmin ? 'pengunggahnya' : 'Anda'} dan admin
    </p>
  )
}

/** Ke rak tempat buku ini dibuka, selama raknya masih terlihat oleh akun ini, atau ke halaman lain asalnya. */
function Back({ id }: { id: number }) {
  const from = originOf(useLocation().state)
  const { data: user } = useCurrentUser()
  // Riwayat browser bertahan setelah ganti akun, dan pembaca tidak bisa membuka halaman admin.
  const page =
    from === bookAnnotationsPath(id)
      ? 'Anotasi'
      : from === uploadPath && canUpload(user)
        ? 'Unggah buku'
        : from === collectionPath && user?.role === 'admin'
          ? 'Koleksi'
          : from && isUserPath(from) && user?.role === 'admin'
            ? 'Aktivitas pengguna'
            : from === OFFLINE_SHELF
              ? 'Rak Offline'
              : from === MY_BOOKS_SHELF && user?.role === 'contributor'
                ? MY_BOOKS
                : from === '/'
                  ? 'Beranda'
                  : undefined
  const isShelf = !page && (from?.startsWith('/shelves/') ?? false)
  const { data, isPending } = useQuery({ ...shelvesQuery, enabled: isShelf })
  // Sebelum daftar raknya ada, belum diketahui ke mana tombol ini menuju.
  const isUnknown = isShelf && isPending
  const shelf = isShelf && data?.find((item) => shelfPath(item.id) === from)
  const [to, label] =
    from && page ? [from, page] : shelf ? [shelfPath(shelf.id), shelf.name] : [catalogPath, 'Katalog']
  return (
    <div className={cn('mb-4 md:mb-6', isUnknown && 'invisible')}>
      <BackLink to={to}>{label}</BackLink>
    </div>
  )
}

const LINK = 'underline decoration-border decoration-1 underline-offset-4 hover:decoration-current'

/** Seperti filter aktif di katalog. Satu bentuk per tag, karena namanya boleh berisi koma. */
function Tags({ tags }: { tags: string[] }) {
  if (tags.length === 0) return null
  return (
    <ul aria-label="Tag" className="mt-6 flex flex-wrap gap-2">
      {tags.map((tag) => (
        <li key={tag} className="max-w-full">
          <Button asChild variant="secondary" className="max-w-full rounded-full px-4">
            <Link to={catalogWith('tag', tag)}>
              <span className="truncate">{tag}</span>
            </Link>
          </Button>
        </li>
      ))}
    </ul>
  )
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

const megabytes = new Intl.NumberFormat('id', { maximumFractionDigits: 1 })

/** Hanya yang diketahui; tidak ada baris kosong. */
function Facts({ book }: { book: BookDetail }) {
  const shelves = useQuery(shelvesQuery).data?.filter(({ id }) => book.my_shelf_ids.includes(id))
  const language = languageName(book.language)
  const inCatalog = (filter: FilterName, value: string, label = value) => (
    // Area sentuhnya lebih tinggi daripada tulisannya.
    <Link
      to={catalogWith(filter, value)}
      className={cn(LINK, 'relative after:absolute after:-inset-x-2 after:-inset-y-3.5')}
    >
      {label}
    </Link>
  )
  const facts: [string, ReactNode][] = [
    ['Halaman', book.page_count > 0 && book.page_count],
    [
      'Seri',
      book.series && (
        <>
          {inCatalog('series', book.series)}
          {' '}
          {seriesNumber(book)}
        </>
      ),
    ],
    ['Terbit', book.published_year],
    ['Penerbit', book.publisher && inCatalog('publisher', book.publisher)],
    ['Bahasa', language && inCatalog('language', book.language, language)],
    ['ISBN', book.isbn],
    ['Ukuran PDF', `${megabytes.format(Math.max(0.1, book.file_size_bytes / 1024 / 1024))} MB`],
    // Jawaban server lama tidak menyebut pengunggahnya sama sekali.
    ['Diunggah oleh', book.uploader && (book.uploader.is_you ? 'Anda' : book.uploader.display_name)],
    [
      'Di rak',
      shelves && shelves.length > 0 && (
        <ul className="flex flex-wrap gap-x-5">
          {shelves.map((shelf) => (
            <li key={shelf.id} className="min-w-0">
              <Link
                to={shelfPath(shelf.id)}
                state={openedFrom(bookPath(book.id))}
                className={cn(LINK, 'relative after:absolute after:-inset-x-2 after:-inset-y-3.5')}
              >
                {shelf.name}
              </Link>
            </li>
          ))}
        </ul>
      ),
    ],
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

function Loading({ id }: { id: number }) {
  return (
    <>
      <Back id={id} />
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
      <Link to={catalogPath}>Kembali ke katalog</Link>
    </Button>
  )
}

function NotFound() {
  return (
    <StatusMessage
      icon={BookX}
      title="Buku tidak ditemukan"
      description="Buku ini mungkin sudah dihapus atau tidak lagi dibagikan."
    >
      <ToCatalog />
    </StatusMessage>
  )
}
