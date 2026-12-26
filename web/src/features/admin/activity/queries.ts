import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import { ApiError } from '@/api/errors'
import type { components } from '@/api/schema'

export type UserBook = components['schemas']['UserBook']

/** Mungkin baru saja berubah di perangkat pengguna itu. */
const FRESH = { staleTime: 0, networkMode: 'always' } as const
/** Terpisah dari data milik sendiri (`books`, `shelves`, `annotations`), yang artinya lain. */
const key = (userId: number, ...rest: (string | number)[]) => ['user-activity', userId, ...rest]
const PAGES = {
  initialPageParam: undefined as string | undefined,
  getNextPageParam: (page: { next_cursor: string | null }) => page.next_cursor ?? undefined,
}
const PAGE_SIZE = 48

export const userQuery = (userId: number) =>
  queryOptions({
    queryKey: key(userId),
    queryFn: ({ signal }) =>
      unwrap(
        api.GET('/api/users/{userId}', {
          params: { path: { userId } },
          signal,
        }),
      ),
    ...FRESH,
  })

export const userReadingQuery = (userId: number) =>
  infiniteQueryOptions({
    queryKey: key(userId, 'reading'),
    queryFn: ({ pageParam, signal }) =>
      unwrap(
        api.GET('/api/users/{userId}/reading', {
          params: {
            path: { userId },
            query: { limit: PAGE_SIZE, cursor: pageParam },
          },
          signal,
        }),
      ),
    ...PAGES,
    ...FRESH,
  })

export const userShelvesQuery = (userId: number) =>
  queryOptions({
    queryKey: key(userId, 'shelves'),
    queryFn: ({ signal }) =>
      unwrap(
        api.GET('/api/users/{userId}/shelves', {
          params: { path: { userId } },
          signal,
        }),
      ).then(({ items }) => items),
    ...FRESH,
  })

export const userShelfBooksQuery = (userId: number, shelfId: number) =>
  infiniteQueryOptions({
    queryKey: key(userId, 'shelves', shelfId),
    queryFn: ({ pageParam, signal }) =>
      unwrap(
        api.GET('/api/users/{userId}/shelves/{shelfId}/books', {
          params: {
            path: { userId, shelfId },
            query: { limit: PAGE_SIZE, cursor: pageParam },
          },
          signal,
        }),
      ),
    ...PAGES,
    ...FRESH,
  })

export const userAnnotatedBooksQuery = (userId: number) =>
  queryOptions({
    queryKey: key(userId, 'annotations'),
    queryFn: ({ signal }) =>
      unwrap(
        api.GET('/api/users/{userId}/annotations/books', {
          params: { path: { userId } },
          signal,
        }),
      ).then(({ items }) => items),
    ...FRESH,
  })

export const userBookAnnotationsQuery = (userId: number, bookId: number) =>
  queryOptions({
    queryKey: key(userId, 'annotations', bookId),
    queryFn: ({ signal }) =>
      unwrap(
        api.GET('/api/users/{userId}/books/{bookId}/annotations', {
          params: { path: { userId, bookId } },
          signal,
        }),
      ),
    ...FRESH,
  })

export const isGone = (error: unknown) => error instanceof ApiError && error.status === 404

/** Id di alamat; `null` bila bukan id. */
export const idIn = (param = '') => (/^[1-9]\d{0,14}$/.test(param) ? Number(param) : null)
