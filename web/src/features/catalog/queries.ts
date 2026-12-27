import { infiniteQueryOptions, keepPreviousData, queryOptions } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import { withSort, type CatalogParams, type NameFilter } from './catalog-params'

const PAGE_SIZE = 48

/** Semua key katalog diawali `['books']`: invalidate yang itu setelah buku atau progres berubah. */
export const booksQuery = (params: CatalogParams) =>
  infiniteQueryOptions({
    queryKey: ['books', 'list', params],
    queryFn: ({ pageParam, signal }) =>
      unwrap(
        api.GET('/api/books', {
          params: { query: { ...withSort(params), limit: PAGE_SIZE, cursor: pageParam } },
          signal,
        }),
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    // Hasil lama tetap tampil selagi pencarian berikutnya dimuat.
    placeholderData: keepPreviousData,
  })

export const continueReadingQuery = queryOptions({
  queryKey: ['books', 'continue'],
  queryFn: ({ signal }) =>
    unwrap(
      api.GET('/api/books/continue-reading', {
        params: { query: { limit: 3 } },
        signal,
      }),
    ),
  // Tambahan saja: bila gagal, katalog tampil tanpanya tanpa menunggu percobaan ulang.
  retry: false,
  // Selalu berubah setelah membaca, dan user biasanya baru kembali dari sana.
  staleTime: 0,
})

const VALUE_PATHS = {
  language: '/api/languages',
  tag: '/api/tags',
  author: '/api/authors',
  publisher: '/api/publishers',
  series: '/api/series',
} as const

/** Nilai yang bisa dipilih untuk satu filter; `q` mencocokkan awal nama. */
export const filterValuesQuery = (name: NameFilter, q: string, sort?: 'book_count') =>
  infiniteQueryOptions({
    queryKey: ['books', 'filter-values', name, q, sort],
    queryFn: ({ pageParam, signal }) => {
      const init = {
        params: { query: { q: q || undefined, sort, limit: 100, cursor: pageParam } },
        signal,
      }
      return unwrap(api.GET(VALUE_PATHS[name], init))
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    placeholderData: keepPreviousData,
  })

/** Untuk memilih filter: yang paling banyak bukunya lebih dulu. */
export const mostUsedQuery = (name: NameFilter, q = '') => filterValuesQuery(name, q, 'book_count')
