import { useCallback, useSyncExternalStore } from 'react'
import type { components } from '@/api/schema'
import type { BookDetail } from '@/features/book/queries'
import type { LocalFile } from '@/features/reader/pdf/source'
import { progressQueue } from '@/features/reader/progress/queue'
import { OPEN_TIMEOUT_MS, transact, under } from './db'
import { savedIds, writeSavedIds } from './saved'

type Progress = components['schemas']['ReadingProgress']
type Annotations = components['schemas']['BookAnnotations']

/** Sebesar ini satu tulisan ke perangkat, dan paling banyak sebesar ini yang ada di memori. */
export const CHUNK_SIZE = 1024 * 1024

export interface OfflineBook {
  user: number
  id: number
  /** Versi berkasnya. Server belum pernah mengganti berkas sebuah buku, tetapi bila itu terjadi. */
  sha: string
  size: number
  /** Byte dari awal berkas yang sudah tertulis. */
  received: number
  /** Kosong selama berkasnya belum lengkap. */
  savedAt: string | null
  /** Dari jawaban terakhir server, termasuk posisi bacanya. */
  detail: BookDetail
}

export const isComplete = (book: OfflineBook) => book.savedAt !== null

/** Buku ini dihapus dari perangkat selagi ditulis, mis. dibatalkan di tab lain. */
export class RemovedError extends Error {
  override name = 'RemovedError'
}

// ---- Daftar untuk tampilan ----------------------------------------------------------------------

export interface ListedBook extends OfflineBook {
  /** Alamat sementara dari sampul yang tersimpan. */
  cover: string | null
}

/** `unreadable`: penyimpanannya gagal atau tidak menjawab, jadi isinya tidak diketahui. */
export type Listed = readonly ListedBook[] | 'unreadable'

let shown: { user: number; books: Listed } | null = null
const listeners = new Set<() => void>()
const covers = new Map<string, string>()
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('agam-offline')
channel?.addEventListener('message', () => {
  // Penyimpanannya sibuk: daftarnya dibaca lagi di perubahan berikutnya.
  if (shown) refresh(shown.user, false).catch(() => {})
})

const coverName = ({ user, id, detail }: OfflineBook) => `${user}/${id}/${detail.cover_url}`

function show(user: number, books: readonly OfflineBook[]): void {
  shown = {
    user,
    books: books.map((book) => ({ ...book, cover: covers.get(coverName(book)) ?? null })),
  }
  writeSavedIds(
    user,
    books.filter(isComplete).map(({ id }) => id),
  )
  listeners.forEach((notify) => notify())
}

let refreshes = 0

/**
 * Membaca ulang daftarnya dari perangkat. `tell`: juga di tab lain. Bila gagal, daftar yang sudah
 * tampil dan yang tercatat di saved.ts tetap: Safari kadang tidak menjawab, padahal bukunya ada.
 */
export async function refresh(user: number, tell = true): Promise<readonly OfflineBook[]> {
  const turn = ++refreshes
  if (tell) channel?.postMessage(null)
  try {
    const books = await readList(user)
    if (turn === refreshes) show(user, books)
    return books
  } catch (error) {
    if (turn === refreshes && shown?.user !== user) {
      shown = { user, books: 'unreadable' }
      listeners.forEach((notify) => notify())
    }
    throw error
  }
}

/**
 * Sesudah `id` ditulis (`book`) atau dihapus. Itu sudah berhasil, juga bila daftarnya lambat dibaca
 * ulang; maka hanya perubahan itu yang ditampilkan dan dicatat.
 */
export async function showWritten(user: number, id: number, book?: OfflineBook): Promise<void> {
  try {
    await refresh(user)
  } catch {
    if (shown?.user === user && shown.books !== 'unreadable') {
      const others = shown.books.filter((other) => other.id !== id)
      return show(user, book ? [...others, book] : others)
    }
    const ids = [...savedIds(user)].filter((other) => other !== id)
    writeSavedIds(user, book && isComplete(book) ? [...ids, id] : ids)
  }
}

/** Beserta sampulnya, yang ditaruh di `covers`. */
async function readList(user: number): Promise<readonly OfflineBook[]> {
  const books = await booksOf(user)
  for (const book of books) {
    const name = coverName(book)
    if (covers.has(name)) continue
    const cover = await transact<Cover | undefined>(
      ['covers'],
      'readonly',
      (stores, done) => {
        const request = stores.covers.get([user, book.id])
        request.onsuccess = () => done(request.result as Cover | undefined)
      },
      OPEN_TIMEOUT_MS,
    )
    if (cover)
      covers.set(name, URL.createObjectURL(new Blob([cover.data], { type: cover.type })))
  }
  return books
}

const subscribe = (notify: () => void) => {
  listeners.add(notify)
  return () => void listeners.delete(notify)
}

/** `null` selama belum terbaca. */
export function useOfflineBooks(user: number | undefined): Listed | null {
  return useSyncExternalStore(
    // Tetap sama antar-render: kalau tidak, yang gagal dicoba lagi di setiap render.
    useCallback(
      (notify) => {
        const stop = subscribe(notify)
        if (user !== undefined && (shown?.user !== user || shown.books === 'unreadable'))
          refresh(user).catch(() => {}) // tercatat di `shown`
        return stop
      },
      [user],
    ),
    () => (shown !== null && shown.user === user ? shown.books : null),
  )
}

// ---- Buku ---------------------------------------------------------------------------------------

export const booksOf = (user: number) =>
  transact<OfflineBook[]>(
    ['books'],
    'readonly',
    (stores, done) => {
      const request = stores.books.getAll(under(user))
      request.onsuccess = () => done(request.result as OfflineBook[])
    },
    OPEN_TIMEOUT_MS,
  )

export const findBook = (user: number, id: number) =>
  transact<OfflineBook | undefined>(['books'], 'readonly', (stores, done) => {
    const request = stores.books.get([user, id])
    request.onsuccess = () => done(request.result as OfflineBook | undefined)
  })

/**
 * Mulai menyimpan, atau melanjutkan yang terputus bila berkasnya masih sama. `resume`: hanya yang
 * masih tercatat; yang dibatalkan, mungkin di tab lain, tidak dimulai lagi.
 */
export const beginBook = (user: number, detail: BookDetail, resume = false) =>
  transact<OfflineBook>(['books', 'chunks'], 'readwrite', (stores, done, fail) => {
    const request = stores.books.get([user, detail.id])
    request.onsuccess = () => {
      const old = request.result as OfflineBook | undefined
      if (resume && !old) return fail(new RemovedError())
      const { file_sha256: sha, file_size_bytes: size } = detail
      const isSame = old?.sha === sha && old.size === size
      if (!isSame) stores.chunks.delete(under(user, detail.id))
      const book: OfflineBook = {
        ...(isSame ? old : { user, id: detail.id, sha, size, received: 0, savedAt: null }),
        detail,
      }
      stores.books.put(book)
      done(book)
    }
  })

/** Potongan berikutnya, tertulis bersama catatan kemajuannya atau tidak sama sekali. */
export async function writeChunk(book: OfflineBook, data: ArrayBuffer): Promise<OfflineBook> {
  const { user, id, sha, received } = book
  const next = await transact<OfflineBook>(['books', 'chunks'], 'readwrite', (stores, done, fail) => {
    const request = stores.books.get([user, id])
    request.onsuccess = () => {
      const now = request.result as OfflineBook | undefined
      if (now?.sha !== sha || now.received !== received) return fail(new RemovedError())
      const total = received + data.byteLength
      const changed: OfflineBook = {
        ...now,
        received: total,
        savedAt: total === now.size ? new Date().toISOString() : null,
      }
      try {
        stores.chunks.put(data, [user, id, received / CHUNK_SIZE])
        stores.books.put(changed)
        done(changed)
      } catch (error) {
        // Tanpa ini hanya terlihat sebagai transaksi yang batal, juga bila perangkatnya penuh.
        fail(error as Error)
      }
    }
  })
  showChanged(next)
  channel?.postMessage(null)
  return next
}

function showChanged(book: OfflineBook): void {
  if (shown?.user !== book.user) return
  // Baru saja berhasil ditulis, jadi sekarang bisa dibaca lagi.
  if (shown.books === 'unreadable') return void refresh(book.user, false).catch(() => {})
  show(
    book.user,
    shown.books.map((other) => (other.id === book.id ? book : other)),
  )
}

/** Tidak melakukan apa pun bila bukunya tidak tersimpan. */
async function change(
  user: number,
  id: number,
  edit: (book: OfflineBook) => OfflineBook,
): Promise<void> {
  const changed = await transact<OfflineBook | undefined>(['books'], 'readwrite', (stores, done) => {
    const request = stores.books.get([user, id])
    request.onsuccess = () => {
      if (!request.result) return
      const book = edit(request.result as OfflineBook)
      stores.books.put(book)
      done(book)
    }
  })
  if (changed) showChanged(changed)
}

export async function removeBook(user: number, id: number): Promise<void> {
  await transact<void>(['books', 'covers', 'annotations', 'chunks'], 'readwrite', (stores) => {
    stores.books.delete([user, id])
    stores.covers.delete([user, id])
    stores.annotations.delete([user, id])
    stores.chunks.delete(under(user, id))
  })
  dropCovers(`${user}/${id}/`)
  await showWritten(user, id)
}

function dropCovers(prefix: string): void {
  for (const [name, url] of covers) {
    if (!name.startsWith(prefix)) continue
    URL.revokeObjectURL(url)
    covers.delete(name)
  }
}

/** Buku semua akun kecuali `keep`. Antrean yang belum terkirim tidak ada di sini. */
export async function removeOthers(keep: number): Promise<void> {
  const users = await transact<Set<number>>(['books'], 'readonly', (stores, done) => {
    const request = stores.books.getAllKeys()
    request.onsuccess = () => done(new Set((request.result as [number, number][]).map(([u]) => u)))
  })
  for (const user of users) if (user !== keep) await removeUser(user)
}

export async function removeUser(user: number): Promise<void> {
  await transact<void>(['books', 'covers', 'annotations', 'chunks'], 'readwrite', (stores) => {
    for (const store of Object.values(stores)) store.delete(under(user))
  })
  dropCovers(`${user}/`)
  show(user, [])
  shown = null
  channel?.postMessage(null)
}

// ---- Yang menyertai berkasnya -------------------------------------------------------------------

interface Cover {
  type: string
  data: ArrayBuffer
}

/** Hanya untuk buku yang disimpan. */
export const putCover = (user: number, id: number, cover: Cover | null) =>
  transact<void>(['books', 'covers'], 'readwrite', (stores) => {
    const request = stores.books.getKey([user, id])
    request.onsuccess = () => {
      if (cover && request.result !== undefined) stores.covers.put(cover, [user, id])
      else stores.covers.delete([user, id])
    }
  })

/** Hanya untuk buku yang disimpan. */
export const keepAnnotations = (user: number, id: number, annotations: Annotations) =>
  transact<void>(['books', 'annotations'], 'readwrite', (stores) => {
    const request = stores.books.getKey([user, id])
    request.onsuccess = () => {
      if (request.result !== undefined) stores.annotations.put(annotations, [user, id])
    }
  })

/**
 * Mengganti `old`, isi yang dibaca sebelum server ditanya. `false` bila sejak itu ditulis lagi, mungkin
 * oleh tab lain: jawaban server bisa lebih lama daripada itu.
 */
export const replaceAnnotations = (
  user: number,
  id: number,
  old: Annotations | undefined,
  annotations: Annotations,
) =>
  transact<boolean>(['books', 'annotations'], 'readwrite', (stores, done) => {
    const book = stores.books.getKey([user, id])
    const request = stores.annotations.get([user, id])
    request.onsuccess = () => {
      const isSame = JSON.stringify(request.result) === JSON.stringify(old)
      if (isSame && book.result !== undefined) stores.annotations.put(annotations, [user, id])
      done(isSame)
    }
  })

export const keptAnnotations = (user: number, id: number) =>
  transact<Annotations | undefined>(['annotations'], 'readonly', (stores, done) => {
    const request = stores.annotations.get([user, id])
    request.onsuccess = () => done(request.result as Annotations | undefined)
  })

const timeOf = (position: { client_updated_at: string | null } | null | undefined) =>
  Date.parse(position?.client_updated_at ?? '') || 0

/** Posisi terakhir yang dikonfirmasi server, untuk membuka bukunya di sana saat offline. */
export const keepProgress = (user: number, id: number, progress: Progress) =>
  change(user, id, (book) =>
    timeOf(progress) < timeOf(book.detail.progress)
      ? book
      : { ...book, detail: { ...book.detail, progress } },
  )

/** Sampul lain untuk buku yang sudah tersimpan. */
export async function replaceCover(
  user: number,
  id: number,
  cover_url: string | null,
  cover: Cover | null,
): Promise<void> {
  await putCover(user, id, cover)
  await change(user, id, (book) => ({ ...book, detail: { ...book.detail, cover_url } }))
}

/**
 * Yang lebih lama tidak menimpa posisi yang lebih baru di perangkat. `cover_url` tetap alamat sampul
 * yang tersimpan; yang baru dicatat oleh `replaceCover`.
 */
export const keepDetail = (user: number, id: number, detail: BookDetail) =>
  change(user, id, (book) => {
    const { progress, cover_url } = book.detail
    const isOlder = timeOf(detail.progress) < timeOf(progress)
    return { ...book, detail: { ...detail, cover_url, ...(isOlder && { progress }) } }
  })

/** Termasuk halaman yang dibaca offline dan belum terkirim. */
export function latestProgress({ user, id, detail }: OfflineBook): Progress | null {
  const { progress } = detail
  const waiting = progressQueue(user).get(id)
  if (!waiting || timeOf(waiting) <= timeOf(progress)) return progress
  const { page, percentage, client_updated_at } = waiting
  return {
    updated_at: null,
    ...progress,
    ...{ page, percentage, client_updated_at },
    book_id: id,
    status: progress?.status === 'finished' ? 'finished' : 'reading',
  }
}

/** Seperti yang ditampilkan katalog dan halaman detail. */
export const asBook = (book: ListedBook): BookDetail => ({
  ...book.detail,
  cover_url: book.cover,
  progress: latestProgress(book),
})

type Sortable = Pick<BookDetail, 'title' | 'progress'>

export const lastReadFirst = (a: Sortable, b: Sortable) =>
  (b.progress?.client_updated_at ?? '').localeCompare(a.progress?.client_updated_at ?? '') ||
  a.title.localeCompare(b.title, 'id')

// ---- Membaca ------------------------------------------------------------------------------------

/** Berkasnya untuk reader. Hanya satu potongan yang ditahan di memori. */
export async function openFile(user: number, id: number): Promise<LocalFile | null> {
  const book = await findBook(user, id)
  if (!book || !isComplete(book)) return null
  let last: { index: number; data: Promise<ArrayBuffer> } | null = null
  const chunk = (index: number) => {
    if (last?.index !== index) {
      const data = readChunk(book, index)
      last = { index, data }
      data.catch(() => (last = null))
    }
    return last.data
  }
  return {
    size: book.size,
    read: async (begin, end) => {
      const result = new Uint8Array(end - begin)
      for (let at = begin; at < end; ) {
        const index = Math.floor(at / CHUNK_SIZE)
        const from = at - index * CHUNK_SIZE
        const part = new Uint8Array(await chunk(index)).subarray(from, from + end - at)
        result.set(part, at - begin)
        at += part.byteLength
      }
      return result
    },
  }
}

async function readChunk(book: OfflineBook, index: number): Promise<ArrayBuffer> {
  const { user, id, size } = book
  const data = await transact<ArrayBuffer | undefined>(['chunks'], 'readonly', (stores, done) => {
    const request = stores.chunks.get([user, id, index])
    request.onsuccess = () => done(request.result as ArrayBuffer | undefined)
  })
  if (data?.byteLength === Math.min(CHUNK_SIZE, size - index * CHUNK_SIZE)) return data
  // Hilang atau rusak: bukan lagi buku yang lengkap. Sisanya diambil lagi saat ada internet.
  await transact<void>(['books', 'chunks'], 'readwrite', (stores) => {
    const request = stores.books.get([user, id])
    request.onsuccess = () => {
      if (!request.result) return
      stores.books.put({
        ...(request.result as OfflineBook),
        received: index * CHUNK_SIZE,
        savedAt: null,
      })
      stores.chunks.delete(IDBKeyRange.bound([user, id, index], [user, id, []]))
    }
  })
  await refresh(user)
  throw new Error('Berkas offline tidak lengkap')
}
