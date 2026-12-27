import { onlineManager, QueryClient } from '@tanstack/react-query'
import { ApiError } from '@/api/errors'

const MAX_RETRIES = 2

/**
 * Hanya kegagalan sementara (jaringan, 5xx) yang layak dicoba ulang; 4xx akan gagal lagi. Saat
 * offline juga tidak: halaman langsung mengatakannya, dan memuat ulang sendiri saat online.
 */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (!(error instanceof ApiError) || !onlineManager.isOnline()) return false
  return failureCount < MAX_RETRIES && (error.status === 0 || error.status >= 500)
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      // `always`: permintaan saat offline gagal dengan pesan, bukan tertunda tanpa penjelasan.
      queries: {
        staleTime: 30_000,
        retry: shouldRetry,
        networkMode: 'always',
        refetchOnReconnect: true,
        refetchOnWindowFocus: () => onlineManager.isOnline(),
      },
      mutations: { networkMode: 'always' },
    },
  })
}
