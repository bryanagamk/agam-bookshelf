import { CloudOff } from 'lucide-react'
import { Link } from 'react-router'
import { BackLink } from '@/components/BackLink'
import { PageHeader } from '@/components/PageHeader'
import { Button } from '@/components/ui/button'
import { useCurrentUser } from '@/features/auth/current-user'
import { useOffline } from '@/features/auth/use-offline'
import { BookItemsSkeleton } from '@/features/catalog/BookItems'
import { catalogPath } from '@/features/catalog/catalog-path'
import { useCatalogView } from '@/features/catalog/catalog-view'
import { Notice } from '@/features/catalog/Notice'
import { openedFrom } from '@/lib/came-from-app'
import { isComplete, useOfflineBooks } from './library'
import { OfflineBooks } from './OfflineBooks'
import { useSavedIds } from './saved'
import { OFFLINE_SHELF } from './shelf'
import { Unreadable } from './Unreadable'

const linkState = openedFrom(OFFLINE_SHELF)

/** Rak otomatis: semua buku di perangkat ini. Tidak dikenal server, jadi tidak bisa diubah. */
export function Component() {
  const user = useCurrentUser().data?.id
  const isOffline = useOffline()
  const [view] = useCatalogView()
  const count = useSavedIds(user).size
  const listed = useOfflineBooks(user)
  const isUnreadable = listed === 'unreadable'
  const all = isUnreadable ? null : listed
  // Yang belum lengkap hanya bisa dibuka dengan internet.
  const books = isOffline ? all?.filter(isComplete) : all
  const isEmpty = books?.length === 0
  return (
    <>
      <div className="mb-2 md:mb-4">
        <BackLink to="/shelves">Rak</BackLink>
      </div>
      <PageHeader
        title="Offline"
        description={
          count > 0
            ? `${count} buku · Tersimpan di perangkat ini`
            : 'Buku yang tersimpan di perangkat ini'
        }
        actions={
          !isEmpty &&
          !isUnreadable && (
            <Button asChild variant="secondary" className="rounded-full">
              <Link to="/profile#buku-offline">
                Kelola <span className="sr-only">buku offline</span>
              </Link>
            </Button>
          )
        }
      />
      {isUnreadable ? (
        <Unreadable user={user!} />
      ) : !books ? (
        <BookItemsSkeleton view={view} count={Math.min(count, 10) || 3} />
      ) : isEmpty ? (
        <Notice
          icon={CloudOff}
          title="Belum ada buku offline"
          description={`${isOffline ? 'Saat ada internet, buka' : 'Buka'} sebuah buku lalu ketuk “Simpan untuk offline”. Bukunya otomatis masuk ke rak ini.`}
        >
          {!isOffline && (
            <Button asChild className="rounded-full">
              <Link to={catalogPath}>Buka katalog</Link>
            </Button>
          )}
        </Notice>
      ) : (
        <OfflineBooks books={books} view={view} linkState={linkState} menu={!isOffline} />
      )}
    </>
  )
}
