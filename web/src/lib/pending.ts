import { useSyncExternalStore } from 'react'

/**
 * Yang belum sampai di server, menurut penyimpanan perangkat ini. Satu entri per buku untuk posisi
 * baca, dan satu per perubahan anotasi. Kuncinya memuat id user, jadi tidak pernah terkirim untuk
 * akun lain.
 */
export const QUEUE_KEY = /^agam\.reader\.(highlights|notes|changes)\.(\d+)\.(\d+)$/
export const progressKey = (userId: number) => `agam.reader.progress.${userId}`

const listeners = new Set<() => void>()

/** Dipanggil setiap kali antrean di tab ini ditulis. */
export const pendingChanged = () => listeners.forEach((notify) => notify())

export interface Pending {
  /** Dikirim sendiri begitu tersambung. */
  changes: number
  /** Catatan yang belum pernah disimpan penulisnya; tidak dikirim sendiri. */
  drafts: number
}

/** Per buku. */
export function pendingBooks(userId: number): Map<number, Pending> {
  const books = new Map<number, Pending>()
  const add = (book: number, changes: number, drafts = 0) => {
    const old = books.get(book) ?? { changes: 0, drafts: 0 }
    if (changes + drafts > 0)
      books.set(book, { changes: old.changes + changes, drafts: old.drafts + drafts })
  }
  try {
    for (const key of Object.keys(localStorage)) {
      const [, kind, user, book] = QUEUE_KEY.exec(key) ?? []
      if (Number(user) !== userId) continue
      const entries = Object.values(read(key))
      const drafts = kind === 'notes' ? entries.filter((entry) => !entry?.auto).length : 0
      add(Number(book), entries.length - drafts, drafts)
    }
    for (const book of Object.keys(read(progressKey(userId)))) add(Number(book), 1)
  } catch {
    // Penyimpanan diblokir: tidak ada antrean yang bertahan.
  }
  return books
}

function read(key: string): Record<string, { auto?: boolean } | null> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? '{}')
    return typeof stored === 'object' && stored !== null ? (stored as never) : {}
  } catch {
    return {}
  }
}

export function pendingTotal(userId: number): Pending {
  const total = { changes: 0, drafts: 0 }
  for (const { changes, drafts } of pendingBooks(userId).values()) {
    total.changes += changes
    total.drafts += drafts
  }
  return total
}

export function subscribePending(notify: () => void): () => void {
  listeners.add(notify)
  window.addEventListener('storage', notify)
  return () => {
    listeners.delete(notify)
    window.removeEventListener('storage', notify)
  }
}

/** Berapa perubahan yang menunggu dikirim. */
export const usePendingChanges = (userId: number | undefined) =>
  useSyncExternalStore(subscribePending, () =>
    userId === undefined ? 0 : pendingTotal(userId).changes,
  )
