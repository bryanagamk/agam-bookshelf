import { useSyncExternalStore } from 'react'

/**
 * Buku mana yang lengkap tersimpan, untuk tanda di sampul dan untuk memutuskan apakah penyimpanan
 * offline perlu dibuka sama sekali. Salinan ringan dari IndexedDB (library.ts), yang mencocokkannya
 * setiap kali aplikasi dibuka.
 */
export const savedKey = (userId: number) => `agam.offline.${userId}`

const NONE: ReadonlySet<number> = new Set()
const listeners = new Set<() => void>()
let last: { key: string; raw: string | null; ids: ReadonlySet<number> } | null = null

export function savedIds(userId: number | undefined): ReadonlySet<number> {
  if (userId === undefined) return NONE
  const key = savedKey(userId)
  try {
    const raw = localStorage.getItem(key)
    if (last?.key === key && last.raw === raw) return last.ids
    const stored: unknown = JSON.parse(raw ?? '[]')
    last = { key, raw, ids: Array.isArray(stored) ? new Set(stored as number[]) : NONE }
    return last.ids
  } catch {
    return NONE
  }
}

export function writeSavedIds(userId: number, ids: readonly number[]): void {
  try {
    if (ids.length === 0) localStorage.removeItem(savedKey(userId))
    else localStorage.setItem(savedKey(userId), JSON.stringify(ids))
  } catch {
    // Tanpa daftar ini bukunya tetap ada, dan dicoba lagi saat aplikasi dibuka berikutnya.
  }
  listeners.forEach((notify) => notify())
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify)
  window.addEventListener('storage', notify)
  return () => {
    listeners.delete(notify)
    window.removeEventListener('storage', notify)
  }
}

export const useSavedIds = (userId: number | undefined) =>
  useSyncExternalStore(subscribe, () => savedIds(userId))
