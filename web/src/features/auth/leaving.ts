const KEY = 'agam.leaving'

/**
 * Pengguna sudah meminta keluar, tetapi jawaban server mungkin tidak pernah sampai. `queue`: antrean
 * yang ia tahu akan hilang (features/offline/leave.ts).
 */
export interface Leaving {
  user: number
  queue: string
}

export function readLeaving(): Leaving | null {
  try {
    const { user, queue } = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Leaving>
    return user !== undefined && queue !== undefined ? { user, queue } : null
  } catch {
    return null
  }
}

export function writeLeaving(leaving: Leaving | null): void {
  try {
    if (leaving) localStorage.setItem(KEY, JSON.stringify(leaving))
    else localStorage.removeItem(KEY)
  } catch {
    // Tanpa penanda, bukunya dihapus saat akun lain masuk.
  }
}

/** Server sudah menjawab siapa yang masuk; `null` = tidak ada. Akun yang keluar dihapus isinya. */
export function settleLeaving(signedIn: number | null): void {
  const leaving = readLeaving()
  if (!leaving) return
  if (leaving.user === signedIn) return writeLeaving(null)
  import('@/features/offline/leave').then((offline) => offline.finishLeaving(leaving)).catch(() => {})
}
