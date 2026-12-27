import type { components } from '@/api/schema'

const STORAGE_KEY = 'agam.session'

/** Penanda yang tersimpan sudah usang dan tidak bisa diganti maupun dihapus. */
let unusable = false

/**
 * Siapa yang terakhir masuk di browser ini: id user, atau '' setelah keluar. Cookie sesi dipakai
 * bersama semua tab, jadi tab yang user-nya berbeda dari penanda ini sudah usang. Disimpan (bukan
 * hanya disiarkan), supaya tab yang dibekukan saat pergantian tetap mengetahuinya. `null` = tidak tahu.
 */
export function readSessionMarker(): string | null {
  if (unusable) return null
  try {
    return localStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}

export function writeSessionMarker(userId: number | null): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(userId ?? ''))
    unusable = false
  } catch {
    // Penyimpanan penuh atau diblokir. Penanda lama akan menolak semua tulisan, jadi harus hilang;
    // tanpa penanda, identitas ditanyakan ke server sebelum setiap tulisan.
    try {
      localStorage.removeItem(STORAGE_KEY)
      unusable = false
    } catch {
      unusable = true
    }
  }
}

const ACCOUNT_KEY = 'agam.account'

/** Yang dibutuhkan untuk membuka aplikasi tanpa internet; sengaja tanpa email. */
export type StoredAccount = Pick<components['schemas']['User'], 'id' | 'display_name' | 'role'>

/** Disimpan selama akunnya masuk di browser ini. `null`: baru saja keluar, atau sesinya habis. */
export function storeAccount(user: StoredAccount | null): void {
  try {
    if (!user) return localStorage.removeItem(ACCOUNT_KEY)
    const { id, display_name, role } = user
    localStorage.setItem(ACCOUNT_KEY, JSON.stringify({ id, display_name, role }))
  } catch {
    // Penyimpanan diblokir: aplikasi hanya bisa dibuka saat online.
  }
}

/** Hanya bila akun itu memang yang terakhir masuk, juga menurut tab lain. */
export function readAccount(): StoredAccount | null {
  try {
    const account = JSON.parse(localStorage.getItem(ACCOUNT_KEY) ?? 'null') as StoredAccount | null
    const isValid =
      typeof account?.id === 'number' &&
      typeof account.display_name === 'string' &&
      typeof account.role === 'string'
    return isValid && readSessionMarker() === String(account.id) ? account : null
  } catch {
    return null
  }
}

/** Dipanggil saat tab lain masuk atau keluar. */
export function watchSessionMarker(onChange: () => void): () => void {
  const listener = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) onChange()
  }
  window.addEventListener('storage', listener)
  return () => window.removeEventListener('storage', listener)
}
