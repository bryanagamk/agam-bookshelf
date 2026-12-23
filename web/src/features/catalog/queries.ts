import { infiniteQueryOptions, keepPreviousData, queryOptions } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import type { CatalogParams, FilterName } from './catalog-params'

const PAGE_SIZE = 48

/** Semua key katalog diawali `['books']`: invalidate yang itu setelah buku atau progres berubah. */
export const booksQuery = (params: CatalogParams) =>
  infiniteQueryOptions({
    queryKey: ['books', 'list', params],
    queryFn: ({ pageParam, signal }) =>
      unwrap(
        api.GET('/api/books', {
          params: { query: { ...params, limit: PAGE_SIZE, cursor: pageParam } },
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

/** Nilai yang bisa dipilih untuk satu filter; `q` mencocokkan awal nama. */
export const filterValuesQuery = (name: FilterName, q: string) =>
  infiniteQueryOptions({
    queryKey: ['books', 'filter-values', name, q],
    queryFn: ({ pageParam, signal }) => {
      const init = {
        params: { query: { q: q || undefined, limit: 100, cursor: pageParam } },
        signal,
      }
      if (name === 'tag') return unwrap(api.GET('/api/tags', init))
      if (name === 'author') return unwrap(api.GET('/api/authors', init))
      return unwrap(api.GET('/api/series', init))
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    placeholderData: keepPreviousData,
  })
