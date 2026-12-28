import { useSyncExternalStore } from 'react'
import { progressQueue, timeOf } from '@/features/reader/progress/queue'
import { serverNow } from '@/features/reader/progress/serverClock'
import { forgetReads } from '@/lib/read-queue'
import {
  goneBooks,
  goneKey,
  pendingBooks,
  pendingChanged,
  positionsKey,
  progressKey,
  QUEUE_KEY,
  read,
  subscribePending,
  type Pending,
} from '@/lib/pending'

let lastGone: { state: string; books: ({ id: number; title: string } & Pending)[] } = {
  state: '[]',
  books: [],
}

/** Hanya yang masih punya perubahan yang belum terkirim, beserta jumlahnya. */
export const useGoneBooks = (userId: number) =>
  useSyncExternalStore(subscribePending, () => {
    const pending = pendingBooks(userId, true)
    const books = [...goneBooks(userId)].flatMap(([id, title]) => {
      const waiting = pending.get(id)
      return waiting ? [{ id, title, ...waiting }] : []
    })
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

/** Bukunya terlihat lagi; yang belum terkirim tetap menunggu. */
export function unmarkGone(userId: number, book: number): void {
  const gone = goneBooks(userId)
  gone.delete(book)
  writeGone(userId, gone)
}

/** Membuang semua yang belum terkirim untuk buku itu, juga posisi bacanya. */
export function dropPending(userId: number, book: number): void {
  removeKeys(
    (key) => {
      const [, , user, id] = QUEUE_KEY.exec(key) ?? []
      return Number(user) === userId && Number(id) === book
    },
  )
  const queue = progressQueue(userId)
  const position = queue.get(book)
  if (position) queue.remove(book, position)
  unmarkGone(userId, book)
}

/** Buku privat bisa terlihat lagi, tetapi buku yang dihapus tidak akan pernah. */
const KEEP_POSITION_MS = 180 * 24 * 60 * 60_000

/**
 * Melepas posisi baca yang sudah selama itu menunggu buku yang tidak ada lagi, supaya buku itu tidak
 * ditanyakan ke server selamanya. Tulisan pengguna tetap menunggu sampai ia sendiri menghapusnya.
 */
export function dropOldPositions(userId: number): void {
  const queue = progressQueue(userId)
  for (const id of goneBooks(userId).keys()) {
    const position = queue.get(id)
    if (position && serverNow() - timeOf(position) > KEEP_POSITION_MS) queue.remove(id, position)
    if (!queue.get(id) && !pendingBooks(userId).has(id)) unmarkGone(userId, id)
  }
}

/** Semua yang belum terkirim milik akun itu, setelah ia keluar. */
export function dropAccount(userId: number): void {
  removeKeys(
    (key) =>
      Number(QUEUE_KEY.exec(key)?.[2]) === userId ||
      key === progressKey(userId) ||
      key === positionsKey(userId) ||
      key === goneKey(userId),
  )
  forgetReads(userId)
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
