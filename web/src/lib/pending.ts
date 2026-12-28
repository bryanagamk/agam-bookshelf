import { useSyncExternalStore } from 'react'
import { waitingReads } from './read-pages'

/**
 * Yang belum sampai di server, menurut penyimpanan perangkat ini. Satu entri per buku untuk posisi
 * baca, dan satu per perubahan anotasi. Kuncinya memuat id user, jadi tidak pernah terkirim untuk
 * akun lain.
 */
export const QUEUE_KEY = /^agam\.reader\.(highlights|notes|changes)\.(\d+)\.(\d+)$/
export const progressKey = (userId: number) => `agam.reader.progress.${userId}`
/** Halaman yang dibaca per hari; isinya di read-pages.ts. */
export const readKey = (userId: number) => `agam.reader.read.${userId}`
/** Yang diketahui perangkat ini tentang posisi di server; bukan antrean. */
export const positionsKey = (userId: number) => `agam.reader.positions.${userId}`

const listeners = new Set<() => void>()

/** Dipanggil setiap kali antrean di tab ini ditulis. */
export const pendingChanged = () => listeners.forEach((notify) => notify())

export interface Pending {
  /** Dikirim sendiri begitu tersambung. */
  changes: number
  /** Catatan yang belum pernah disimpan penulisnya; tidak dikirim sendiri. */
  drafts: number
}

type Entry = { auto?: boolean; kind?: string; failed?: boolean } | null

/**
 * Bukan perubahan yang dikenali pengguna: yang ia buang sebelum server memastikannya ditarik lagi,
 * begitu juga bookmark yang katanya gagal disimpan.
 */
const isWithdrawal = (entry: Entry) => entry?.failed || /^discard/.test(entry?.kind ?? '')

/**
 * Per buku. `shown`: untuk hitungan yang dilihat pengguna, jadi tanpa penarikan. Penarikan tetap harus
 * dikirim, dan hilang bila akunnya keluar. Posisi baca di buku yang tidak ada lagi tidak dihitung:
 * tidak ada yang bisa dilakukan pengguna dengannya, tetapi tetap disimpan untuk saat bukunya terlihat
 * lagi.
 */
export function pendingBooks(userId: number, shown = false): Map<number, Pending> {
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
      const entries = Object.values(read(key)).filter(
        (entry) => !(shown && kind === 'changes' && isWithdrawal(entry)),
      )
      const drafts = kind === 'notes' ? entries.filter((entry) => !entry?.auto).length : 0
      add(Number(book), entries.length - drafts, drafts)
    }
    const gone = goneBooks(userId)
    for (const book of Object.keys(read(progressKey(userId))))
      if (!gone.has(Number(book))) add(Number(book), 1)
  } catch {
    // Penyimpanan diblokir: tidak ada antrean yang bertahan.
  }
  return books
}

export function read(key: string): Record<string, Entry> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? '{}')
    return typeof stored === 'object' && stored !== null ? (stored as never) : {}
  } catch {
    return {}
  }
}

/** Yang hilang bila akunnya keluar. Halaman yang dibaca dihitung satu per buku. */
export function pendingTotal(userId: number): Pending {
  const total = { changes: new Set(waitingReads(userId).map(({ book }) => book)).size, drafts: 0 }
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

/** Berapa perubahan yang menunggu dikirim, di semua buku atau di satu buku. */
export const usePendingChanges = (userId: number | undefined, book?: number) =>
  useSyncExternalStore(subscribePending, () => {
    if (userId === undefined) return 0
    const gone = goneBooks(userId)
    let count = 0
    for (const [id, { changes }] of pendingBooks(userId, true))
      if (!gone.has(id) && (book === undefined || id === book)) count += changes
    return count
  })

// ---- Buku yang tidak ada lagi di server, atau dibuat privat -------------------------------------

/** Yang belum terkirim untuk buku itu menunggu sampai bukunya terlihat lagi; lihat features/offline/gone.ts. */
export const goneKey = (userId: number) => `agam.gone.${userId}`

/** Judulnya per buku. */
export function goneBooks(userId: number): Map<number, string> {
  const books = Object.entries(read(goneKey(userId)))
  return new Map(books.map(([id, title]) => [Number(id), String(title)]))
}
