import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { BookOpen, Upload } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useNavigationType } from 'react-router'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { Button } from '@/components/ui/button'
import { useCurrentUser } from '@/features/auth/current-user'
import { canUpload } from '@/features/auth/roles'
import type { Book } from '@/features/book/book'
import { usePageTitle } from '@/lib/use-page-title'
import { BookBrowser } from './BookBrowser'
import { BookItemsSkeleton } from './BookItems'
import { isFiltering } from './catalog-params'
import { useCatalogView } from './catalog-view'
import { ContinueReading, ContinueReadingSkeleton } from './ContinueReading'
import { Notice } from './Notice'
import { booksQuery, continueReadingQuery } from './queries'
import { useCatalogParams } from './use-catalog-params'

export function Component() {
  usePageTitle('Katalog')
  // Setelah user mulai memakai kontrolnya, jangan pernah menggantinya dengan kerangka memuat.
  const [touched, setTouched] = useState(false)
  const [params, change] = useCatalogParams(() => setTouched(true))
  const filtering = isFiltering(params)
  const [view, setView] = useCatalogView()
  const list = useInfiniteQuery(booksQuery(params))
  const libraryIsEmpty =
    !filtering && !list.isPlaceholderData && list.data?.pages[0]?.items.length === 0
  const continuing = useContinueReading({ listReady: !list.isPending, skip: touched, filtering })
  const toolbar = useKeepInView(filtering)

  return (
    <>
      <h1 className="sr-only">Katalog</h1>
      {/* "Lanjutkan membaca" ditunggu dulu, supaya grid tidak terdorong turun setelah tampil. */}
      {continuing.waiting ? (
        <SkeletonGroup label="Memuat katalog…">
          <ContinueReadingSkeleton />
          <div className="mb-6 h-12 max-w-md rounded-full bg-secondary" />
          <BookItemsSkeleton view={view} />
        </SkeletonGroup>
      ) : libraryIsEmpty ? (
        <EmptyLibrary />
      ) : (
        <>
          {!filtering && <ContinueReading books={continuing.books} />}
          <BookBrowser
            label="Semua buku"
            query={list}
            params={params}
            onChange={change}
            view={view}
            onView={setView}
            toolbar={toolbar}
          />
        </>
      )}
    </>
  )
}

const MAX_WAIT_MS = 1000

/**
 * Bagian di atas kolom cari: halaman baru tampil setelah isinya pasti, karena yang datang
 * belakangan akan mendorong semua di bawahnya. Yang terlambat tampil saat katalog dibuka lagi.
 */
function useContinueReading({
  listReady,
  skip,
  filtering,
}: {
  listReady: boolean
  skip: boolean
  filtering: boolean
}) {
  const { data, isPending } = useQuery(continueReadingQuery)
  // Kembali ke daftar yang sudah dimuat: tampil seketika, supaya posisi gulirnya bisa dipulihkan.
  const isBack = useNavigationType() === 'POP'
  const [late, setLate] = useState(listReady && isBack)
  const [shown, setShown] = useState<Book[] | null>(null)
  useEffect(() => {
    if (!listReady) return
    const timer = setTimeout(() => setLate(true), MAX_WAIT_MS)
    return () => clearTimeout(timer)
  }, [listReady])

  const waiting = !filtering && !skip && !shown && (!listReady || (isPending && !late))
  const latest = data?.items ?? []
  if (!filtering && !waiting) {
    if (!shown) setShown(latest)
    // Isi yang lebih baru hanya bila tingginya tetap sama.
    else if (latest !== shown && latest.length > 0 && latest.length === shown.length)
      setShown(latest)
  }
  return { books: shown ?? [], waiting }
}

/** "Lanjutkan membaca" di atasnya muncul dan hilang; kolom cari tidak boleh ikut keluar dari layar. */
function useKeepInView(changed: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  const previous = useRef(changed)
  useLayoutEffect(() => {
    if (previous.current === changed) return
    previous.current = changed
    const top = ref.current?.getBoundingClientRect().top ?? 0
    if (top < 0 || top > window.innerHeight / 2) ref.current?.scrollIntoView({ block: 'start' })
  }, [changed])
  return ref
}

function EmptyLibrary() {
  const mayUpload = canUpload(useCurrentUser().data)
  return (
    <Notice
      icon={BookOpen}
      title="Perpustakaan masih kosong"
      description={
        mayUpload
          ? 'Unggah PDF pertama, lalu semua pembaca bisa membukanya dari sini.'
          : 'Buku yang sudah diunggah akan muncul di sini.'
      }
    >
      {mayUpload && (
        <Button asChild className="rounded-full">
          <Link to="/admin/upload">
            <Upload aria-hidden />
            Unggah buku
          </Link>
        </Button>
      )}
    </Notice>
  )
}
