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

/** Per buku. `annotations`: tanpa posisi baca. */
export function pendingBooks(userId: number, only?: 'annotations'): Map<number, Pending> {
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
    if (!only) for (const book of Object.keys(read(progressKey(userId)))) add(Number(book), 1)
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

/** Berapa perubahan yang menunggu dikirim, di semua buku atau di satu buku. */
export const usePendingChanges = (userId: number | undefined, book?: number) =>
  useSyncExternalStore(subscribePending, () => {
    if (userId === undefined) return 0
    const gone = goneBooks(userId)
    let count = 0
    for (const [id, { changes }] of pendingBooks(userId))
      if (!gone.has(id) && (book === undefined || id === book)) count += changes
    return count
  })

// ---- Buku yang sudah dihapus di server ----------------------------------------------------------

/** Yang belum terkirim untuk buku itu tidak akan pernah sampai; pemiliknya yang memutuskan. */
const goneKey = (userId: number) => `agam.gone.${userId}`

/** Judulnya per buku. */
export function goneBooks(userId: number): Map<number, string> {
  const books = Object.entries(read(goneKey(userId)))
  return new Map(books.map(([id, title]) => [Number(id), String(title)]))
}

let lastGone: { state: string; books: ({ id: number; title: string } & Pending)[] } = {
  state: '[]',
  books: [],
}

/** Beserta jumlah yang belum terkirim untuk masing-masing. */
export const useGoneBooks = (userId: number) =>
  useSyncExternalStore(subscribePending, () => {
    const pending = pendingBooks(userId)
    const books = [...goneBooks(userId)].map(([id, title]) => ({
      ...{ id, title, changes: 0, drafts: 0 },
      ...pending.get(id),
    }))
    const state = JSON.stringify(books)
    if (state !== lastGone.state) lastGone = { state, books }
    return lastGone.books
  })

function writeGone(userId: number, books: Map<number, string>): void {
  try {
    if (books.size === 0) localStorage.removeItem(goneKey(userId))
    else localStorage.setItem(goneKey(userId), JSON.stringify(Object.fromEntries(books)))
  } catch {
    // Diketahui lagi saat dikirim berikutnya.
  }
  pendingChanged()
}

export const markGone = (userId: number, book: number, title: string) =>
  writeGone(userId, goneBooks(userId).set(book, title))

/** Membuang semua yang belum terkirim untuk buku itu. */
export function dropPending(userId: number, book: number): void {
  removeKeys(
    (key) => {
      const [, , user, id] = QUEUE_KEY.exec(key) ?? []
      return Number(user) === userId && Number(id) === book
    },
  )
  const gone = goneBooks(userId)
  gone.delete(book)
  writeGone(userId, gone)
}

/** Semua yang belum terkirim milik akun itu, setelah ia keluar. */
export function dropAccount(userId: number): void {
  removeKeys(
    (key) =>
      Number(QUEUE_KEY.exec(key)?.[2]) === userId ||
      key === progressKey(userId) ||
      key === goneKey(userId),
  )
  pendingChanged()
}

function removeKeys(isWanted: (key: string) => boolean): void {
  try {
    for (const key of Object.keys(localStorage)) if (isWanted(key)) localStorage.removeItem(key)
  } catch {
    // Penyimpanan diblokir: tidak ada yang tersimpan.
  }
}

/** Tulisan yang belum terkirim, untuk disalin. */
export function unsentText(userId: number, book: number): string {
  const key = (kind: string) => `agam.reader.${kind}.${userId}.${book}`
  const highlights = read(key('highlights')) as Record<string, { page: number; quote: string }>
  const notes = Object.entries(
    read(key('notes')) as Record<
      string,
      { page: number; quote?: string; body: string; edit?: { body: string } }
    >,
  )
  const passages = [
    ...notes.map(([name, { page, quote, body, edit }]) => ({
      page,
      quote: quote ?? highlights[name]?.quote,
      body: edit?.body ?? body,
    })),
    ...Object.entries(highlights)
      .filter(([name]) => !notes.some(([other]) => other === name))
      .map(([, { page, quote }]) => ({ page, quote, body: '' })),
  ]
  return passages
    .sort((a, b) => a.page - b.page)
    .map(({ page, quote, body }) =>
      [`Halaman ${page}`, quote && `“${quote}”`, body].filter(Boolean).join('\n'),
    )
    .join('\n\n')
}
