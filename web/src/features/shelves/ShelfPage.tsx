import {
  infiniteQueryOptions,
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
} from '@tanstack/react-query'
import { BookOpen, CloudAlert, FolderX } from 'lucide-react'
import { lazy, Suspense } from 'react'
import { Link, useParams } from 'react-router'
import { api, unwrap } from '@/api/client'
import { errorMessage } from '@/api/errors'
import { BackLink } from '@/components/BackLink'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { StatusMessage } from '@/components/StatusMessage'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { BookBrowser } from '@/features/catalog/BookBrowser'
import { BookItemsSkeleton } from '@/features/catalog/BookItems'
import { isFiltering, type CatalogParams } from '@/features/catalog/catalog-params'
import { useCatalogView } from '@/features/catalog/catalog-view'
import { Notice } from '@/features/catalog/Notice'
import { useCatalogParams } from '@/features/catalog/use-catalog-params'
import { shelfBooksKey, shelvesQuery, type Shelf } from './queries'

/** Pemilik rak saja yang membutuhkannya. */
const OwnerActions = lazy(() => import('./OwnerActions'))

const shelfBooksQuery = (shelfId: number, params: CatalogParams) =>
  infiniteQueryOptions({
    queryKey: [...shelfBooksKey(shelfId), params],
    queryFn: ({ pageParam, signal }) =>
      unwrap(
        api.GET('/api/shelves/{shelfId}/books', {
          params: { path: { shelfId }, query: { ...params, limit: 48, cursor: pageParam } },
          signal,
        }),
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    placeholderData: keepPreviousData,
  })

export function Component() {
  const { shelfId = '' } = useParams()
  // Rak yang baru dibagikan orang lain belum tentu ada di daftar yang tersimpan.
  const { data, error, isFetching, refetch } = useQuery({
    ...shelvesQuery,
    refetchOnMount: 'always',
  })
  const shelf = data?.find(({ id }) => String(id) === shelfId)
  if (shelf) return <ShelfContent key={shelf.id} shelf={shelf} />
  if (isFetching) return <Loading />
  if (error) {
    return (
      <StatusMessage icon={CloudAlert} title="Rak gagal dimuat" description={errorMessage(error)}>
        <Button className="rounded-full" onClick={() => void refetch()}>
          Coba lagi
        </Button>
      </StatusMessage>
    )
  }
  return (
    <StatusMessage
      icon={FolderX}
      title="Rak tidak ditemukan"
      description="Rak ini mungkin sudah dihapus atau tidak lagi dibagikan."
    >
      <Button asChild className="rounded-full">
        <Link to="/shelves">Lihat semua rak</Link>
      </Button>
    </StatusMessage>
  )
}

function ShelfContent({ shelf }: { shelf: Shelf }) {
  const [params, change] = useCatalogParams()
  const [view, setView] = useCatalogView()
  const query = useInfiniteQuery(shelfBooksQuery(shelf.id, params))
  const isEmpty =
    !isFiltering(params) &&
    !query.isPlaceholderData &&
    !query.hasNextPage &&
    query.data?.pages.every((page) => page.items.length === 0)
  const who = shelf.is_owner
    ? shelf.is_public
      ? 'Terlihat oleh pembaca lain'
      : 'Hanya Anda yang melihat'
    : `Rak milik ${shelf.owner.display_name}`
  return (
    <>
      <Back />
      <PageHeader
        title={shelf.name}
        description={`${shelf.book_count} buku · ${who}`}
        actions={
          shelf.is_owner && (
            <Suspense fallback={<Skeleton className="h-11 w-40 rounded-full dense:h-9" />}>
              <OwnerActions shelf={shelf} />
            </Suspense>
          )
        }
      />
      {isEmpty ? (
        <Notice
          icon={BookOpen}
          title="Rak ini masih kosong"
          description={
            shelf.is_owner
              ? 'Tekan ⋯ di sebelah judul buku di katalog untuk menyimpannya ke sini.'
              : 'Belum ada buku di rak ini.'
          }
        >
          {shelf.is_owner && (
            <Button asChild className="rounded-full">
              <Link to="/">Buka katalog</Link>
            </Button>
          )}
        </Notice>
      ) : (
        <BookBrowser
          label="Isi rak"
          query={query}
          params={params}
          onChange={change}
          view={view}
          onView={setView}
          shelf={shelf.is_owner ? shelf : undefined}
        />
      )}
    </>
  )
}

const Back = () => (
  <div className="mb-2 md:mb-4">
    <BackLink to="/shelves">Rak</BackLink>
  </div>
)

function Loading() {
  const [view] = useCatalogView()
  return (
    <>
      <Back />
      <SkeletonGroup label="Memuat rak…">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="mt-3 mb-8 h-4 w-32" />
        <BookItemsSkeleton view={view} count={5} />
      </SkeletonGroup>
    </>
  )
}
