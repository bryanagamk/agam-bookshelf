import type { QueryClient } from '@tanstack/react-query'
import { hasLogoutGuards } from './logout-guard'

const unfinished = new Set<string>()

/**
 * Pekerjaan yang hanya ada di memori tab ini dan bertahan saat pindah halaman, mis. draf ulasan atau
 * unggahan yang gagal. Berbeda dari `guardLogout`: keluar akun tidak bertanya, tetapi aplikasi tidak
 * boleh memuat ulang sendiri selama ada isinya.
 */
export function setUnsavedWork(name: string, exists: boolean): void {
  if (exists) unfinished.add(name)
  else unfinished.delete(name)
}

const forgetters = new Set<(keep: number | null) => void>()

/**
 * Untuk yang menyimpan pekerjaan di memori per akun: `forget` harus membuang milik semua akun selain
 * `keep`, beserta penandanya.
 */
export const onAccountLeft = (forget: (keep: number | null) => void) => void forgetters.add(forget)

/** Setelah keluar atau ganti akun. Tidak saat sesinya habis: orang yang sama mungkin masuk lagi. */
export const forgetWork = (keep: number | null) => forgetters.forEach((forget) => forget(keep))

/** Wajib ditanyakan sebelum memuat ulang tanpa diminta pengguna. */
export const mayReload = (client: QueryClient) =>
  unfinished.size === 0 && !hasLogoutGuards() && client.isMutating() === 0

const RELOADS_KEY = 'agam.reloads'

/**
 * Batas untuk memuat ulang tanpa diminta: sekali per `reason` di tab ini, supaya penyebab yang tidak
 * hilang tidak berputar. `everyMs`: boleh lagi setelah selama itu. Tanpa sessionStorage tidak ada
 * yang mengingatnya, jadi tidak pernah.
 */
export function mayReloadOnce(reason: string, everyMs = Infinity): boolean {
  try {
    const reloads = JSON.parse(sessionStorage.getItem(RELOADS_KEY) ?? '{}') as Record<string, number>
    const at = reloads[reason]
    // Jam yang mundur tidak memberi jatah baru.
    if (at !== undefined && Date.now() - at < everyMs) return false
    sessionStorage.setItem(RELOADS_KEY, JSON.stringify({ ...reloads, [reason]: Date.now() }))
    return true
  } catch {
    return false
  }
}

const QUESTION =
  'Ada yang belum selesai atau belum disimpan di tab ini, mis. ulasan, unggahan, atau catatan. Isinya hilang bila halaman dimuat ulang.\n\nTetap muat ulang?'

const CONFIRMED_FOR_MS = 2000
let confirmedAt = -Infinity

/** Pasang di `beforeunload` selama ada yang bisa hilang. Diam bila baru dijawab di `confirmReload`. */
export function warnBeforeUnload(event: BeforeUnloadEvent): void {
  if (performance.now() - confirmedAt > CONFIRMED_FOR_MS) event.preventDefault()
}

/**
 * Untuk tombol yang memuat ulang. Selalu bertanya sendiri, karena iPhone tidak menampilkan
 * peringatan `beforeunload`.
 */
export function confirmReload(): boolean {
  if (unfinished.size === 0 && !hasLogoutGuards()) return true
  if (!window.confirm(QUESTION)) return false
  confirmedAt = performance.now()
  return true
}
