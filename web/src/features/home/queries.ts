import { queryOptions } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'

/** Satu lebih dari yang ditampilkan: dari situ diketahui apakah masih ada yang lain. */
export const READING_SHOWN = 3
export const NEWEST_SHOWN = 6

/**
 * Setiap bagian punya tombol "Coba lagi" sendiri, jadi yang gagal langsung mengatakannya. Key berawalan
 * `['books', 'continue']` dimuat ulang begitu progres baca berubah, lihat features/reader/progress/send.ts.
 */
export const continueReadingQuery = queryOptions({
  queryKey: ['books', 'continue'],
  queryFn: ({ signal }) =>
    unwrap(
      api.GET('/api/books/continue-reading', {
        params: { query: { limit: READING_SHOWN + 1 } },
        signal,
      }),
    ),
  retry: false,
  staleTime: 0,
})

export const continueSeriesQuery = queryOptions({
  queryKey: ['books', 'continue', 'series'],
  queryFn: ({ signal }) =>
    unwrap(api.GET('/api/series/continue', { params: { query: { limit: 24 } }, signal })),
  retry: false,
  staleTime: 0,
})

export const newestQuery = queryOptions({
  queryKey: ['books', 'newest'],
  queryFn: ({ signal }) =>
    unwrap(
      api.GET('/api/books', {
        params: { query: { sort: 'newest', limit: NEWEST_SHOWN + 1 } },
        signal,
      }),
    ),
  retry: false,
  staleTime: 0,
})
