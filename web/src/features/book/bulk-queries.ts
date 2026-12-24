import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import { ApiError, errorMessage } from '@/api/errors'
import { toast } from '@/components/toast'
import { currentUserQuery } from '@/features/auth/current-user'

/** Batas server untuk satu tindakan (`BookIds` di api/components/schemas/books.yaml). */
export const MAX_SELECTED = 1000

/** Untuk satu buku maupun banyak buku sekaligus. */
export function useAllowDownload() {
  const client = useQueryClient()
  return useMutation({
    networkMode: 'always',
    mutationFn: ({ ids, allowed }: { ids: number[]; allowed: boolean }) =>
      unwrap(api.PATCH('/api/books', { body: { ids, download_allowed: allowed } })),
    onSuccess: async (_, { ids, allowed }) => {
      const what = ids.length === 1 ? 'Unduhan' : `Unduhan ${ids.length} buku`
      toast.success(`${what} ${allowed ? 'diizinkan' : 'dinonaktifkan'}`)
      // Ditunggu, supaya tombolnya baru aktif lagi saat keadaan barunya sudah tampil.
      await client.invalidateQueries({ queryKey: ['books'] })
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'unauthorized') return
      toast.error(`Izin unduhan belum tersimpan. ${errorMessage(error)}`)
      if (error instanceof ApiError && error.status === 403)
        void client.invalidateQueries({ queryKey: currentUserQuery.queryKey })
    },
  })
}

/** `attempt`: setiap pembukaan dialog punya jawabannya sendiri. */
export const booksDeleteImpactQuery = (ids: number[], attempt: number) =>
  queryOptions({
    queryKey: ['books', 'delete-impact', attempt, ids],
    queryFn: ({ signal }) =>
      unwrap(api.POST('/api/books/delete-impact', { body: { ids }, signal })),
    networkMode: 'always',
    staleTime: 0,
    gcTime: 0,
  })

export function useDeleteBooks() {
  const client = useQueryClient()
  return async (ids: number[]) => {
    await unwrap(api.POST('/api/books/delete', { body: { ids } }))
    void client.invalidateQueries({ queryKey: ['books'] })
    void client.invalidateQueries({ queryKey: ['shelves'] })
    void client.invalidateQueries({ queryKey: ['annotations'] })
  }
}
