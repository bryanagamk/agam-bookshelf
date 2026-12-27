import { onlineManager, queryOptions, useQuery, type QueryClient } from '@tanstack/react-query'
import { api, beginSession, unwrap } from '@/api/client'
import { ApiError, networkError } from '@/api/errors'
import type { components } from '@/api/schema'
import { toast } from '@/components/toast'
import { forgetWork } from '@/lib/unsaved-work'
import { readLeaving, settleLeaving } from './leaving'
import { readAccount, readSessionMarker, storeAccount, writeSessionMarker } from './session-marker'

/** Isian yang tidak disimpan di perangkat. */
const UNKNOWN_OFFLINE = {
  email: '',
  password_change_suggested: false,
  created_at: '',
  unverified: true,
} as const

export type User = components['schemas']['User'] & {
  /** Server belum menjawab: ini akun yang terakhir masuk, dari perangkat dan tanpa email. */
  unverified?: true
}

const queryKey = ['auth', 'me'] as const

/** Lebih lama dari ini, aplikasi dibuka dulu dengan akun yang tersimpan. */
const OPEN_TIMEOUT_MS = 5000
/** Sesudah terbuka, koneksi yang lambat boleh menjawab lebih lama. */
const VERIFY_TIMEOUT_MS = 30_000
const ASK_AGAIN_MS = 500
const RECHECK_MS = 15_000

/** Jaringan putus atau server sedang mati. Bukan 401, yang berarti sesinya habis. */
const isUnreachable = (error: unknown) =>
  error instanceof ApiError && (error.status === 0 || error.status >= 500)

export const currentUserQuery = queryOptions({
  queryKey,
  queryFn: async ({ client, signal }): Promise<User> => {
    const known = client.getQueryData<User>(queryKey)
    const mayOpenOffline = () => (!known || known.unverified) && readAccount()
    try {
      const user = await (mayOpenOffline()
        ? withTimeout(known ? VERIFY_TIMEOUT_MS : OPEN_TIMEOUT_MS, askTwice(signal))
        : askWhoIsSignedIn(signal))
      adoptUser(client, user)
      return user
    } catch (error) {
      const account = isUnreachable(error) && mayOpenOffline()
      if (!account) throw error
      const user: User = { ...account, ...UNKNOWN_OFFLINE }
      adoptUser(client, user)
      return user
    }
  },
  refetchOnReconnect: 'always',
  refetchInterval: ({ state }) => (state.data?.unverified ? RECHECK_MS : false),
  staleTime: 5 * 60_000,
  // Cookie bisa berganti tanpa sepengetahuan tab ini, jadi identitas dicek setiap kali terlihat lagi.
  refetchOnWindowFocus: 'always',
})

/** Satu kegagalan sesaat, mis. selagi server diganti, belum berarti offline. */
async function askTwice(signal: AbortSignal): Promise<User> {
  try {
    return await askWhoIsSignedIn(signal)
  } catch (error) {
    if (!isUnreachable(error) || !onlineManager.isOnline()) throw error
    await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS))
    return askWhoIsSignedIn(signal)
  }
}

async function askWhoIsSignedIn(signal: AbortSignal): Promise<User> {
  let marker: string | null
  let user: User
  // Jawaban atas pertanyaan dari sebelum pengguna meminta keluar tidak berarti ia masih masuk.
  const wasLeaving = readLeaving() !== null
  do {
    marker = readSessionMarker()
    user = await unwrap(api.GET('/api/auth/me', { signal }))
    // Tab lain berganti akun selagi menunggu: jawabannya mungkin milik akun lama.
  } while (readSessionMarker() !== marker)
  if (wasLeaving) settleLeaving(user.id)
  return user
}

async function withTimeout<T>(ms: number, call: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(networkError()), ms)
  })
  try {
    return await Promise.race([call, timeout])
  } finally {
    clearTimeout(timer)
  }
}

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
  forgetWork(user.id)
  if (user.unverified) return
  remember(user)
  // Server terjangkau lagi, walau browser tidak pernah merasa offline.
  if (old?.unverified)
    void client.refetchQueries({ type: 'active', predicate: ({ state }) => state.status === 'error' })
}

function remember(user: User): void {
  writeSessionMarker(user.id)
  storeAccount(user)
}

/** Panggil setelah login berhasil, sebelum pindah halaman. Tidak ada sisa data user sebelumnya. */
export function startSession(client: QueryClient, user: User): void {
  leaveSession()
  forgetWork(user.id)
  client.clear()
  client.setQueryData(queryKey, user)
  settleLeaving(user.id)
  remember(user)
}

/** Panggil setelah logout berhasil. Cache dibuang pemanggilnya setelah meninggalkan halaman. */
export function endSession(): void {
  leaveSession()
  forgetWork(null)
  writeSessionMarker(null)
  storeAccount(null)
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
  try {
    const user = await withTimeout(
      CONFIRM_TIMEOUT_MS,
      client.fetchQuery({ ...currentUserQuery, staleTime: 0 }),
    )
    if (user.unverified) throw networkError()
  } catch (error) {
    // Request yang macet tidak boleh ditunggu lagi oleh percobaan berikutnya.
    void client.cancelQueries({ queryKey })
    throw error instanceof ApiError ? error : networkError()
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
