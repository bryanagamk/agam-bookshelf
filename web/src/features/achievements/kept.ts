import type { Achievements } from './streak'

/** Hanya untuk akun yang terakhir membukanya di perangkat ini. Dibaca oleh kept-answer.ts. */
export const KEY = 'agam.achievements'

/** Naikkan bila bentuk `answer` berubah: yang tersimpan sebelumnya lalu tidak dipakai. */
const VERSION = 1

interface Kept {
  version: number
  user: number
  answer: Achievements
}

/** Belum diperiksa: bisa rusak, atau ditulis versi lain. */
export function readKept(): { user?: unknown; answer?: unknown } | null {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Kept> | null
    return kept?.version === VERSION ? kept : null
  } catch {
    return null
  }
}

/** Jawaban server terakhir, untuk ditampilkan saat offline. */
export function keepAchievements(user: number, answer: Achievements): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ version: VERSION, user, answer } satisfies Kept))
  } catch {
    // Penyimpanan penuh atau diblokir: saat offline kartunya tidak tampil.
  }
}

/** Setelah akun itu keluar. Yang tidak diketahui milik siapa ikut dihapus. */
export function forgetAchievements(user: number): void {
  const kept = readKept()
  if (kept && kept.user !== user) return
  try {
    localStorage.removeItem(KEY)
  } catch {
    // Penyimpanan diblokir: tidak ada yang tersimpan.
  }
}
