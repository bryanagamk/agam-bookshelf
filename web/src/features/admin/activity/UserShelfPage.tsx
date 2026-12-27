import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { FolderX } from 'lucide-react'
import { Link, useParams } from 'react-router'
import type { components } from '@/api/schema'
import { BackLink } from '@/components/BackLink'
import { LoadFailed } from '@/components/LoadFailed'
import { PageHeader } from '@/components/PageHeader'
import { StatusMessage } from '@/components/StatusMessage'
import { Button } from '@/components/ui/button'
import { usePageTitle } from '@/lib/use-page-title'
import { userPath, userShelfPath } from '../paths'
import { RowsSkeleton, TAB_TITLE, UserNotFound, Visibility } from './parts'
import { idIn, isGone, userShelfBooksQuery, userShelvesQuery } from './queries'
import { UserBooks } from './UserBooks'

/** Isi satu rak milik pengguna lain, juga yang privat. */
export function Component() {
  const { userId, shelfId } = useParams()
  const [user, shelf] = [idIn(userId), idIn(shelfId)]
  if (!user) return <UserNotFound />
  if (!shelf) return <ShelfNotFound userId={user} />
  return <Page key={`${user}/${shelf}`} userId={user} shelfId={shelf} />
}

function Page({ userId, shelfId }: { userId: number; shelfId: number }) {
  usePageTitle(TAB_TITLE)
  const { data, error, isFetching, refetch } = useQuery(userShelvesQuery(userId))
  const shelf = data?.find(({ id }) => id === shelfId)
  if (isGone(error)) return <UserNotFound />
  if (shelf) return <Content userId={userId} shelf={shelf} />
  if (data && !isFetching) return <ShelfNotFound userId={userId} />
  return (
    <>
      <Back userId={userId} />
      {error ? (
        <LoadFailed
          title="Rak gagal dimuat"
          error={error}
          isFetching={isFetching}
          onRetry={() => void refetch()}
        />
      ) : (
        <RowsSkeleton label="Memuat rak…" />
      )}
    </>
  )
}

function Content(props: { userId: number; shelf: components['schemas']['Shelf'] }) {
  const { userId, shelf } = props
  const query = useInfiniteQuery(userShelfBooksQuery(userId, shelf.id))
  // Dihapus sejak daftar raknya dimuat.
  if (isGone(query.error)) return <ShelfNotFound userId={userId} />
  return (
    <>
      <Back userId={userId} />
      <PageHeader
        title={shelf.name}
        tabTitle={TAB_TITLE}
        description={
          <>
            Rak {shelf.owner.display_name} · {shelf.book_count} buku ·{' '}
            <Visibility isPublic={shelf.is_public} />
          </>
        }
      />
      <UserBooks
        query={query}
        empty="Belum ada buku di rak ini."
        from={userShelfPath(userId, shelf.id)}
      />
    </>
  )
}

const Back = ({ userId }: { userId: number }) => (
  <div className="mb-2 md:mb-4">
    <BackLink to={userPath(userId, 'shelves')}>Rak pengguna</BackLink>
  </div>
)

function ShelfNotFound({ userId }: { userId: number }) {
  return (
    <StatusMessage
      icon={FolderX}
      title="Rak tidak ditemukan"
      description="Rak ini mungkin sudah dihapus."
    >
      <Button asChild className="rounded-full">
        <Link to={userPath(userId, 'shelves')}>Lihat rak pengguna ini</Link>
      </Button>
    </StatusMessage>
  )
}
