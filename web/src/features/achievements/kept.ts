import type { Achievements } from './streak'

/** Hanya untuk akun yang terakhir membukanya di perangkat ini. */
const KEY = 'agam.achievements'

interface Kept {
  user: number
  answer: Achievements
}

function read(): Kept | null {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Kept | null
    const { today, week, badges } = kept?.answer ?? {}
    return typeof today === 'string' && Array.isArray(week) && Array.isArray(badges) ? kept : null
  } catch {
    return null
  }
}

/** Jawaban server terakhir, untuk ditampilkan saat offline. */
export function keepAchievements(user: number, answer: Achievements): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ user, answer } satisfies Kept))
  } catch {
    // Penyimpanan penuh atau diblokir: saat offline kartunya tidak tampil.
  }
}

export function keptAchievements(user: number | undefined): Achievements | null {
  const kept = read()
  return kept && kept.user === user ? kept.answer : null
}

/** Setelah akun itu keluar. */
export function forgetAchievements(user: number): void {
  if (read()?.user !== user) return
  try {
    localStorage.removeItem(KEY)
  } catch {
    // Penyimpanan diblokir: tidak ada yang tersimpan.
  }
}
