import { CloudOff } from 'lucide-react'
import { Link } from 'react-router'
import { useCurrentUser } from '@/features/auth/current-user'
import { BookItemsSkeleton } from '@/features/catalog/BookItems'
import type { CatalogView } from '@/features/catalog/catalog-view'
import { Notice } from '@/features/catalog/Notice'
import { isComplete, useOfflineBooks } from './library'
import { OfflineBooks } from './OfflineBooks'
import { Unreadable } from './Unreadable'

/** Pengganti katalog selama tidak ada internet. */
export function OfflineCatalog({ view }: { view: CatalogView }) {
  const user = useCurrentUser().data?.id
  const books = useOfflineBooks(user)
  if (books === 'unreadable') return <Unreadable user={user!} />
  if (!books) return <BookItemsSkeleton view={view} count={3} />
  const readable = books.filter(isComplete)
  if (readable.length === 0) return <NoOfflineBooks />
  return (
    <section aria-labelledby="buku-offline">
      <div className="mb-6">
        <h2 id="buku-offline" className="text-xl font-bold tracking-tight">
          Buku offline
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Katalog lengkap muncul lagi begitu tersambung.{' '}
          <Link
            to="/profile#buku-offline"
            className="relative underline underline-offset-4 after:absolute after:-inset-x-2 after:-inset-y-3.5"
          >
            Kelola
          </Link>
        </p>
      </div>
      <OfflineBooks books={readable} view={view} menu={false} />
    </section>
  )
}

export const NoOfflineBooks = () => (
  <Notice
    icon={CloudOff}
    title="Belum ada buku offline"
    description="Saat ada internet, buka sebuah buku lalu ketuk “Simpan untuk offline”. Setelah itu bukunya bisa dibaca dari sini tanpa internet."
  />
)
