import { queryOptions, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import { ApiError, errorMessage } from '@/api/errors'
import type { components } from '@/api/schema'
import { toast } from '@/components/toast'

export type BookDetail = components['schemas']['BookDetail']
export type ReadingStatus = components['schemas']['ReadingStatus']
type Progress = components['schemas']['ReadingProgress']
type ProgressChange =
  | { status: ReadingStatus }
  /** Tanpa status, server menurunkannya dari posisi, tetapi tidak pernah menurunkan `finished`. */
  | { status?: undefined; page: number; percentage: number }

const path = (bookId: number) => ({ params: { path: { bookId } } })

export const bookQuery = (id: number) =>
  queryOptions({
    queryKey: ['books', id],
    queryFn: ({ signal }) => unwrap(api.GET('/api/books/{bookId}', { ...path(id), signal })),
    // Tanpa koneksi harus berakhir dengan pesan, bukan menunggu terus.
    networkMode: 'always',
    refetchOnReconnect: true,
  })

export const deleteImpactQuery = (id: number) =>
  queryOptions({
    queryKey: ['books', id, 'delete-impact'],
    queryFn: ({ signal }) =>
      unwrap(api.GET('/api/books/{bookId}/delete-impact', { ...path(id), signal })),
    networkMode: 'always',
    // Angkanya harus yang terbaru setiap kali dialog dibuka.
    staleTime: 0,
    gcTime: 0,
  })

/** Setelah buku berubah: semua daftar dimuat ulang saat tampil lagi, detail buku lain tetap. */
const refreshLists = (client: QueryClient) =>
  client.invalidateQueries({
    predicate: ({ queryKey }) => queryKey[0] === 'books' && typeof queryKey[1] !== 'number',
  })

const SECOND = 1000

/** Server menyimpan detik utuh dan hanya menerima waktu yang lebih baru dari yang tersimpan. */
function timeAfter(progress: Pick<Progress, 'client_updated_at'> | null | undefined): string {
  const now = Math.floor(Date.now() / SECOND) * SECOND
  const stored = Date.parse(progress?.client_updated_at ?? '') || 0
  return new Date(Math.max(now, stored + SECOND)).toISOString()
}

/** Menyimpan pilihan user atas progresnya (status, atau mulai lagi dari awal). */
export function useSaveProgress(bookId: number) {
  const client = useQueryClient()
  const { queryKey } = bookQuery(bookId)
  return useMutation({
    scope: { id: `progress-${bookId}` },
    networkMode: 'always',
    mutationFn: async (change: ProgressChange) => {
      let stored = client.getQueryData(queryKey)?.progress
      // Perangkat lain bisa sudah menulis waktu yang lebih baru; pilihan user tetap yang terakhir.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const body = { ...change, client_updated_at: timeAfter(stored) }
        const { applied, ...progress } = await unwrap(
          api.PUT('/api/books/{bookId}/progress', { ...path(bookId), body }),
        )
        if (applied) return progress
        stored = progress
      }
      throw new ApiError({
        status: 409,
        code: 'unknown_error',
        message: 'Buku ini sedang dibaca di perangkat lain. Coba lagi.',
      })
    },
    onSuccess: async (progress) => {
      await client.cancelQueries({ queryKey, exact: true })
      client.setQueryData(queryKey, (old) => old && { ...old, progress })
      void refreshLists(client)
    },
    onError: (error) => {
      // Sudah diarahkan ke halaman login.
      if (error instanceof ApiError && error.code === 'unauthorized') return
      toast.error(`Progres belum tersimpan. ${errorMessage(error)}`)
      // Buku terhapus, atau progres di server lebih baru: tampilkan yang sebenarnya.
      if (error instanceof ApiError && [404, 409].includes(error.status))
        void client.invalidateQueries({ queryKey, exact: true })
    },
  })
}

export function useDeleteBook(bookId: number) {
  const client = useQueryClient()
  return async () => {
    try {
      await unwrap(api.DELETE('/api/books/{bookId}', path(bookId)))
    } catch (error) {
      // Admin lain lebih dulu menghapusnya: hasilnya sama.
      if (!(error instanceof ApiError && error.status === 404)) throw error
    }
    // Detailnya masih tampil sampai pindah halaman; jangan dimuat ulang menjadi 404.
    void client.invalidateQueries({ queryKey: ['books', bookId], refetchType: 'none' })
    void refreshLists(client)
    void client.invalidateQueries({ queryKey: ['shelves'] })
  }
}
