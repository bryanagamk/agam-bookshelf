import { infiniteQueryOptions, keepPreviousData } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import type { components } from '@/api/schema'
import { Q_MAX } from '@/features/catalog/catalog-params'

export type Book = components['schemas']['Book']

export interface CollectionParams {
  q?: string
  sort?: 'title' | 'newest'
  /** Kosong berarti semua buku. */
  download?: 'yes' | 'no'
}

export function readParams(search: URLSearchParams): CollectionParams {
  const q = search.get('q')?.slice(0, Q_MAX).trim()
  const sort = search.get('sort')
  const download = search.get('download')
  return {
    ...(q && { q }),
    ...((sort === 'title' || sort === 'newest') && { sort }),
    ...((download === 'yes' || download === 'no') && { download }),
  }
}

/** Diawali `['books']`, jadi ikut dimuat ulang setelah buku mana pun berubah. */
export const collectionQuery = ({ q, sort, download }: CollectionParams) =>
  infiniteQueryOptions({
    queryKey: ['books', 'collection', { q, sort, download }],
    queryFn: ({ pageParam, signal }) =>
      unwrap(
        api.GET('/api/books', {
          params: {
            query: {
              q,
              sort,
              download_allowed: download && download === 'yes',
              limit: 100,
              cursor: pageParam,
            },
          },
          signal,
        }),
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    placeholderData: keepPreviousData,
    networkMode: 'always',
  })
