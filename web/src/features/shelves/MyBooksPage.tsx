import { useInfiniteQuery } from '@tanstack/react-query'
import { BookUp, Ellipsis, ShieldAlert, Upload } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { Link } from 'react-router'
import { BackLink } from '@/components/BackLink'
import { deferMenu } from '@/components/deferred'
import { PageHeader } from '@/components/PageHeader'
import { StatusMessage } from '@/components/StatusMessage'
import { Button } from '@/components/ui/button'
import { uploadPath } from '@/features/admin/paths'
import { useCurrentUser } from '@/features/auth/current-user'
import { useOffline } from '@/features/auth/use-offline'
import type { Book } from '@/features/book/book'
import { BookBrowser } from '@/features/catalog/BookBrowser'
import { CARD_MENU_BUTTON } from '@/features/catalog/BookItems'
import { isFiltering } from '@/features/catalog/catalog-params'
import { useCatalogView } from '@/features/catalog/catalog-view'
import { Notice } from '@/features/catalog/Notice'
import { booksQuery } from '@/features/catalog/queries'
import { useCatalogParams } from '@/features/catalog/use-catalog-params'
import { openedFrom } from '@/lib/came-from-app'
import { focusMain } from '@/lib/focus-main'
import { MY_BOOKS, MY_BOOKS_SHELF } from './my-books'

const AdminMenu = deferMenu(async () => (await import('@/features/book/AdminMenu')).AdminMenu, {
  className: 'w-44',
  align: 'end',
})

const linkState = openedFrom(MY_BOOKS_SHELF)

export function Component() {
  const { data: user } = useCurrentUser()
  // Juga untuk kontributor yang perannya baru saja diubah.
  if (user?.role !== 'contributor') return <Refused />
  return <MyBooks />
}

/** Rak otomatis: semua buku unggahan sendiri. Isinya mengikuti unggahan, jadi raknya tidak bisa diubah. */
function MyBooks() {
  const isOffline = useOffline()
  const [params, change] = useCatalogParams()
  const [view, setView] = useCatalogView()
  const query = useInfiniteQuery(booksQuery(params, true))
  const isEmpty =
    !isFiltering(params) &&
    !query.isPlaceholderData &&
    !query.hasNextPage &&
    query.data?.pages.every((page) => page.items.length === 0)
  const upload = !isOffline && (
    <Button asChild className="rounded-full">
      <Link to={uploadPath}>
        <Upload aria-hidden />
        Unggah buku
      </Link>
    </Button>
  )
  return (
    <>
      <div className="mb-2 md:mb-4">
        <BackLink to="/shelves">Rak</BackLink>
      </div>
      <PageHeader
        title={MY_BOOKS}
        description="Semua buku yang Anda unggah"
        actions={!isEmpty && upload}
      />
      {isEmpty ? (
        <Notice
          icon={BookUp}
          title="Belum ada buku unggahan"
          description="Buku yang Anda unggah otomatis masuk ke rak ini."
        >
          {upload}
        </Notice>
      ) : (
        <BookBrowser
          label="Isi rak"
          query={query}
          params={params}
          onChange={change}
          view={view}
          onView={setView}
          linkState={linkState}
          // Semua tindakannya butuh internet.
          menu={!isOffline && ((book) => <Manage book={book} />)}
        />
      )}
    </>
  )
}

function Manage({ book }: { book: Book }) {
  const isDeleted = useRef(false)
  useEffect(
    () => () => {
      // Bukunya hilang dari daftar, beserta tombol ini yang tadi mendapat fokus kembali.
      if (isDeleted.current) setTimeout(focusMain)
    },
    [],
  )
  return (
    <AdminMenu book={book} onDeleted={() => (isDeleted.current = true)}>
      <Button
        variant="ghost"
        size="icon"
        className={CARD_MENU_BUTTON}
        aria-label={`Kelola “${book.title}”`}
      >
        <Ellipsis aria-hidden />
      </Button>
    </AdminMenu>
  )
}

const Refused = () => (
  <StatusMessage
    icon={ShieldAlert}
    title="Khusus kontributor"
    description="Rak ini berisi buku yang diunggah seorang kontributor, untuk dikelolanya sendiri."
  >
    <Button asChild className="rounded-full">
      <Link to="/shelves">Lihat semua rak</Link>
    </Button>
  </StatusMessage>
)
