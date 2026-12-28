import { queryOptions, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import { ApiError, errorMessage } from '@/api/errors'
import type { components, operations } from '@/api/schema'
import { toast } from '@/components/toast'
import { currentUserQuery } from '@/features/auth/current-user'

export type BookDetail = components['schemas']['BookDetail']
export type ReadingStatus = components['schemas']['ReadingStatus']
type BookUpdate = components['schemas']['BookUpdate']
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

/** Tidak lagi menjadi kontributor atau admin: halaman yang terbuka menyesuaikan diri. */
function recheckRole(client: QueryClient, error: unknown) {
  if (error instanceof ApiError && error.status === 403)
    void client.invalidateQueries({ queryKey: currentUserQuery.queryKey })
}

/** `attempt`: setiap pembukaan dialog punya jawabannya sendiri. */
export const deleteImpactQuery = (id: number, attempt: number) =>
  queryOptions({
    queryKey: ['books', id, 'delete-impact', attempt],
    queryFn: async ({ client, signal }) => {
      try {
        return await unwrap(api.GET('/api/books/{bookId}/delete-impact', { ...path(id), signal }))
      } catch (error) {
        recheckRole(client, error)
        throw error
      }
    },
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
      // Sudah diarahkan ke halaman login, atau akunnya berganti dan ini bukan urusan akun yang baru.
      if (error instanceof ApiError && ['unauthorized', 'session_changed'].includes(error.code))
        return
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
      recheckRole(client, error)
      // Admin lain lebih dulu menghapusnya: hasilnya sama.
      if (!(error instanceof ApiError && error.status === 404)) throw error
    }
    // Detailnya masih tampil sampai pindah halaman; jangan dimuat ulang menjadi 404.
    void client.invalidateQueries({ queryKey: ['books', bookId], refetchType: 'none' })
    void refreshLists(client)
    void client.invalidateQueries({ queryKey: ['shelves'] })
  }
}

type EnrichQuery = operations['enrichBook']['parameters']['query']

/** Tidak menulis apa pun; hasilnya hanya usulan untuk formulir. */
export const enrichQuery = (id: number, query: EnrichQuery) =>
  queryOptions({
    queryKey: ['books', id, 'enrich', query],
    queryFn: ({ signal }) =>
      unwrap(
        api.GET('/api/books/{bookId}/enrich', {
          params: { path: { bookId: id }, query },
          signal,
        }),
      ),
    networkMode: 'always',
    // Server sudah menunggu sampai 5 detik; mencoba lagi dilakukan user sendiri.
    retry: false,
    staleTime: 5 * 60 * SECOND,
  })

/** Sampul dulu, lalu metadata. `onCover` dipanggil begitu sampulnya tersimpan. */
export function useSaveBook(bookId: number, onCover: () => void) {
  const client = useQueryClient()
  const { queryKey } = bookQuery(bookId)
  async function show(book: BookDetail) {
    await client.cancelQueries({ queryKey, exact: true })
    client.setQueryData(queryKey, book)
    void refreshLists(client)
  }
  return useMutation({
    networkMode: 'always',
    mutationFn: async ({ cover, changes }: { cover: Blob | null; changes: BookUpdate }) => {
      if (cover) {
        const book = await unwrap(
          api.PUT('/api/books/{bookId}/cover', {
            ...path(bookId),
            headers: { 'Content-Type': 'image/jpeg' },
            // Kontraknya menulis isi berkas sebagai string.
            body: cover as unknown as string,
            bodySerializer: (body) => body,
          }),
        )
        await show(book)
        onCover()
      }
      if (Object.keys(changes).length > 0)
        await show(
          await unwrap(api.PATCH('/api/books/{bookId}', { ...path(bookId), body: changes })),
        )
    },
    onError: (error) => {
      if (!(error instanceof ApiError && error.status === 404)) return
      // Dihapus admin lain. Ketikannya tetap di layar; halaman berikutnya memuat yang sebenarnya.
      void client.invalidateQueries({ queryKey, exact: true, refetchType: 'none' })
      void refreshLists(client)
    },
  })
}
