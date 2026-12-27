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

/** Wajib ditanyakan sebelum memuat ulang tanpa diminta pengguna. */
export const mayReload = (client: QueryClient) =>
  unfinished.size === 0 && !hasLogoutGuards() && client.isMutating() === 0

const QUESTION =
  'Ada ulasan, unggahan, atau catatan di tab ini yang belum disimpan. Isinya hilang bila halaman dimuat ulang.\n\nTetap muat ulang?'

/** Untuk tombol. `guardLogout` tidak ikut: pemasangnya sudah membuat browser bertanya sendiri. */
export const confirmReload = () =>
  unfinished.size === 0 || hasLogoutGuards() || window.confirm(QUESTION)
