const STORAGE_KEY = 'agam.session'

/**
 * Siapa yang terakhir masuk di browser ini: id user, atau '' setelah keluar. Cookie sesi dipakai
 * bersama semua tab, jadi tab yang user-nya berbeda dari penanda ini sudah usang. Disimpan (bukan
 * hanya disiarkan), supaya tab yang dibekukan saat pergantian tetap mengetahuinya. `null` = tidak tahu.
 */
export function readSessionMarker(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}

export function writeSessionMarker(userId: number | null): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(userId ?? ''))
  } catch {
    // Penyimpanan diblokir: pergantian akun baru ketahuan saat tab terlihat lagi (getMe diulang).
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
