import { queryOptions, useQuery, type QueryClient } from '@tanstack/react-query'
import { api, beginSession, unwrap } from '@/api/client'
import { ApiError, networkError } from '@/api/errors'
import type { components } from '@/api/schema'
import { toast } from '@/components/toast'
import { readSessionMarker, writeSessionMarker } from './session-marker'

export type User = components['schemas']['User']

const queryKey = ['auth', 'me'] as const

export const currentUserQuery = queryOptions({
  queryKey,
  queryFn: async ({ client, signal }) => {
    let marker: string | null
    let user: User
    do {
      marker = readSessionMarker()
      user = await unwrap(api.GET('/api/auth/me', { signal }))
      // Tab lain berganti akun selagi menunggu: jawabannya mungkin milik akun lama.
    } while (readSessionMarker() !== marker)
    adoptUser(client, user)
    return user
  },
  staleTime: 5 * 60_000,
  // Cookie bisa berganti tanpa sepengetahuan tab ini, jadi identitas dicek setiap kali terlihat lagi.
  refetchOnWindowFocus: 'always',
})

/** Notifikasi bisa menyebut data akun lama, mis. nama rak privat. */
function leaveSession(): void {
  beginSession()
  toast.dismiss()
}

/** Akun di balik cookie sudah berbeda: tidak ada data atau respons user lama yang boleh tersisa. */
function adoptUser(client: QueryClient, user: User): void {
  const old = client.getQueryData<User>(queryKey)
  if (old && old.id !== user.id) {
    leaveSession()
    client.removeQueries({ predicate: (query) => query.queryKey[0] !== queryKey[0] })
    toast.info(`Sekarang masuk sebagai ${user.display_name}`)
  }
  writeSessionMarker(user.id)
}

/** Panggil setelah login berhasil, sebelum pindah halaman. Tidak ada sisa data user sebelumnya. */
export function startSession(client: QueryClient, user: User): void {
  leaveSession()
  client.clear()
  client.setQueryData(queryKey, user)
  writeSessionMarker(user.id)
}

/** Panggil setelah logout berhasil. Cache dibuang pemanggilnya setelah meninggalkan halaman. */
export function endSession(): void {
  leaveSession()
  writeSessionMarker(null)
}

/** Apakah user yang tampil di tab ini masih pemilik cookie, sejauh yang diketahui browser ini. */
function matchesMarker(client: QueryClient): boolean {
  const user = client.getQueryData<User>(queryKey)
  const marker = readSessionMarker()
  return !user || marker === null || marker === String(user.id)
}

/** Memuat ulang identitas bila tab lain sudah berganti akun. 401 mengarah ke login seperti biasa. */
export function recheckSession(client: QueryClient): void {
  // Penanda hilang: tab lain berganti akun tetapi tidak bisa menyimpannya.
  if (readSessionMarker() === null || !matchesMarker(client))
    void client.invalidateQueries({ queryKey })
}

const CONFIRM_TIMEOUT_MS = 10_000

/** Gagal bila server tidak menjawab: tanpa jawabannya, tulisan bisa masuk ke akun orang lain. */
async function askServer(client: QueryClient): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(networkError()), CONFIRM_TIMEOUT_MS)
  })
  try {
    await Promise.race([client.fetchQuery({ ...currentUserQuery, staleTime: 0 }), timeout])
  } catch (error) {
    // Request yang macet tidak boleh ditunggu lagi oleh percobaan berikutnya.
    void client.cancelQueries({ queryKey })
    throw error instanceof ApiError ? error : networkError()
  } finally {
    clearTimeout(timer)
  }
}

/** Dijalankan API client sebelum setiap permintaan yang mengubah data. */
export async function confirmSession(client: QueryClient): Promise<boolean> {
  const before = client.getQueryData<User>(queryKey)
  // Sedang dicek (tab baru terlihat lagi) atau penandanya tidak ada: hanya server yang tahu.
  if (before && (client.isFetching({ queryKey }) > 0 || readSessionMarker() === null))
    await askServer(client)
  const now = client.getQueryData<User>(queryKey)
  if (before?.id === now?.id && matchesMarker(client)) return true
  recheckSession(client)
  return false
}

export function useCurrentUser() {
  return useQuery(currentUserQuery)
}
