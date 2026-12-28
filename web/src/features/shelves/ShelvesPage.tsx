import { useQuery } from '@tanstack/react-query'
import { ChevronRight, CloudCheck, CloudOff, Plus, SquareLibrary } from 'lucide-react'
import { lazy, Suspense, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { LoadFailed } from '@/components/LoadFailed'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useCurrentUser } from '@/features/auth/current-user'
import { useOffline } from '@/features/auth/use-offline'
import { Notice } from '@/features/catalog/Notice'
import { useOfflineBooks } from '@/features/offline/library'
import { useSavedIds } from '@/features/offline/saved'
import { OFFLINE_SHELF } from '@/features/offline/shelf'
import { fromApp } from '@/lib/came-from-app'
import { MY_BOOKS, MY_BOOKS_SHELF, useMyBooksShelf } from './my-books'
import { shelfPath, shelvesQuery, type Shelf } from './queries'

const ShelfDialog = lazy(() => import('./ShelfDialog'))

export function Component() {
  const { data: shelves, ...list } = useQuery(shelvesQuery)
  const myBooks = useMyBooksShelf()
  const isOffline = useOffline()
  const user = useCurrentUser().data?.id
  const saved = useSavedIds(user).size
  // Hanya dibuka bila ada isinya. Sekaligus mencocokkan jumlahnya.
  const isUnreadable = useOfflineBooks(saved > 0 ? user : undefined) === 'unreadable'
  const navigate = useNavigate()
  const [creating, setCreating] = useState<boolean | null>(null)
  const own = [
    ...(myBooks.exists
      ? [{ to: MY_BOOKS_SHELF, name: MY_BOOKS, details: 'Semua buku yang Anda unggah' }]
      : []),
    ...(shelves ?? []).filter((shelf) => shelf.is_owner).map(toRow),
  ]
  const others = (shelves ?? []).filter((shelf) => !shelf.is_owner).map(toRow)
  // Keduanya ditunggu, supaya daftarnya tidak bergeser dan tidak ada rak yang hilang diam-diam.
  const error = (!shelves && list.error) || myBooks.error
  const createButton = (
    <Button className="rounded-full" onClick={() => setCreating(true)}>
      <Plus aria-hidden />
      Rak baru
    </Button>
  )

  return (
    <>
      <PageHeader title="Rak" actions={!isOffline && shelves && own.length > 0 && createButton} />
      {/* Tidak menunggu server: sudah pasti ada, juga saat rak lain gagal dimuat. */}
      {saved > 0 && <OfflineShelf count={saved} isUnreadable={isUnreadable} />}
      {isOffline ? (
        saved > 0 ? (
          <p className="flex max-w-3xl items-center gap-3 text-sm text-muted-foreground">
            <CloudOff aria-hidden className="size-5 shrink-0" />
            Rak lain butuh internet, dan muncul lagi begitu tersambung.
          </p>
        ) : (
          <Notice
            icon={CloudOff}
            title="Butuh internet"
            description="Rak Anda muncul lagi begitu tersambung. Supaya ada buku yang bisa dibaca tanpa internet, buka sebuah buku saat tersambung lalu ketuk “Simpan untuk offline”."
          />
        )
      ) : shelves && !error && !myBooks.isLoading ? (
        <div className="grid max-w-3xl grid-cols-[minmax(0,1fr)] gap-10">
          {own.length > 0 ? (
            <ShelfList label="Rak saya" rows={own} />
          ) : (
            <Notice
              icon={SquareLibrary}
              title="Belum ada rak"
              description="Kelompokkan buku sesuka Anda, misalnya “Bacaan malam” atau “Untuk Kakak”."
            >
              {createButton}
            </Notice>
          )}
          {others.length > 0 && <ShelfList label="Dari pembaca lain" rows={others} />}
        </div>
      ) : error ? (
        <LoadFailed
          title="Rak gagal dimuat"
          error={error}
          isFetching={list.isFetching || myBooks.isFetching}
          onRetry={() => {
            if (list.error) void list.refetch()
            if (myBooks.error) void myBooks.refetch()
          }}
        />
      ) : (
        <SkeletonGroup label="Memuat rak…" className="max-w-3xl divide-y">
          {[0, 1, 2].map((index) => (
            <div key={index} className="py-4">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="mt-2 h-3 w-24" />
            </div>
          ))}
        </SkeletonGroup>
      )}
      {creating !== null && (
        <Suspense>
          <ShelfDialog
            open={creating}
            onClose={() => setCreating(false)}
            onCreated={(shelf) => void navigate(shelfPath(shelf.id), { state: fromApp })}
          />
        </Suspense>
      )}
    </>
  )
}

/** Bukan rak dari server: hanya ada selama ada buku yang tersimpan di perangkat ini. */
const OfflineShelf = ({ count, isUnreadable }: { count: number; isUnreadable: boolean }) => (
  <section aria-label="Di perangkat ini" className="mb-10 max-w-3xl">
    <h2 className="mb-3 text-sm font-semibold text-muted-foreground">Di perangkat ini</h2>
    <Link
      to={OFFLINE_SHELF}
      state={fromApp}
      className="group flex min-h-16 items-center gap-4 rounded-2xl bg-primary-soft p-4 text-primary-soft-foreground"
    >
      <CloudCheck aria-hidden className="size-6 shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="block font-semibold group-hover:underline">Offline</span>
        <span className="block text-sm">
          {count} buku · {isUnreadable ? 'Sedang tidak bisa dibaca' : 'Bisa dibaca tanpa internet'}
        </span>
      </span>
      <ChevronRight aria-hidden className="size-5 shrink-0" />
    </Link>
  </section>
)

interface Row {
  to: string
  name: string
  details: string
}

const toRow = (shelf: Shelf): Row => ({
  to: shelfPath(shelf.id),
  name: shelf.name,
  details: [
    `${shelf.book_count} buku`,
    shelf.is_owner ? shelf.is_public && 'Publik' : shelf.owner.display_name,
  ]
    .filter(Boolean)
    .join(' · '),
})

function ShelfList({ label, rows }: { label: string; rows: Row[] }) {
  return (
    <section aria-label={label}>
      <h2 className="mb-1 text-sm font-semibold text-muted-foreground">{label}</h2>
      <ul className="divide-y">
        {rows.map(({ to, name, details }) => (
          <li key={to}>
            <Link
              to={to}
              state={fromApp}
              className="group flex min-h-16 items-center gap-4 rounded-md py-3"
            >
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 font-semibold break-words group-hover:underline">
                  {name}
                </span>
                <span className="block text-sm break-words text-muted-foreground">{details}</span>
              </span>
              <ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
