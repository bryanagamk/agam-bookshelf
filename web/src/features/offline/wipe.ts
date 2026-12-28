import { forgetCelebrated } from '@/features/achievements/celebrated'
import { forgetAchievements } from '@/features/achievements/kept'
import { removeUser } from './library'
import { dropAccount } from './gone'
import { stopSaving } from './saver'

/** Akun yang sudah keluar tetapi datanya mungkin belum semua terhapus, mis. aplikasi ditutup. */
const WIPE_KEY = 'agam.wipe'

function waiting(): number[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(WIPE_KEY) ?? '[]')
    return Array.isArray(stored) ? stored.filter((id) => typeof id === 'number') : []
  } catch {
    return []
  }
}

function write(users: number[]): void {
  try {
    if (users.length === 0) localStorage.removeItem(WIPE_KEY)
    else localStorage.setItem(WIPE_KEY, JSON.stringify(users))
  } catch {
    // Tanpa penanda, buku akun ini dihapus saat akun lain masuk.
  }
}

/** Setelah keluar: menghapus buku, catatan tentangnya, pencapaian, dan antrean akun itu dari perangkat. */
export async function wipe(user: number, keepQueue = false): Promise<void> {
  write([...new Set([...waiting(), user])])
  stopSaving(user)
  if (!keepQueue) {
    dropAccount(user)
    // Bisa masih menunggu dikirim, seperti antreannya.
    forgetCelebrated(user)
  }
  forgetAchievements(user)
  await finishWiping()
}

/** Hanya bukunya: antreannya sudah hilang, dan akun itu mungkin sudah masuk lagi. */
export async function finishWiping(): Promise<void> {
  for (const user of waiting()) {
    await removeUser(user)
    write(waiting().filter((id) => id !== user))
  }
}
