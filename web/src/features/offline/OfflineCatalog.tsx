import { CloudOff } from 'lucide-react'
import { Link } from 'react-router'
import { useCurrentUser } from '@/features/auth/current-user'
import { BookItems, BookItemsSkeleton } from '@/features/catalog/BookItems'
import type { CatalogView } from '@/features/catalog/catalog-view'
import { Notice } from '@/features/catalog/Notice'
import { asBook, isComplete, useOfflineBooks } from './library'

/** Pengganti katalog selama tidak ada internet. */
export function OfflineCatalog({ view }: { view: CatalogView }) {
  const books = useOfflineBooks(useCurrentUser().data?.id)
  if (!books) return <BookItemsSkeleton view={view} count={3} />
  const readable = books
    .filter(isComplete)
    .map(asBook)
    // Yang terakhir dibaca lebih dulu.
    .sort(
      (a, b) =>
        (b.progress?.client_updated_at ?? '').localeCompare(a.progress?.client_updated_at ?? '') ||
        a.title.localeCompare(b.title, 'id'),
    )
  if (readable.length === 0)
    return (
      <Notice
        icon={CloudOff}
        title="Belum ada buku offline"
        description="Saat ada internet, buka sebuah buku lalu ketuk “Simpan untuk offline”. Setelah itu bukunya bisa dibaca dari sini tanpa internet."
      />
    )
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
      <BookItems books={readable} view={view} offline />
    </section>
  )
}
