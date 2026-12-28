import { onlineManager, type QueryClient } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { api, unwrap } from '@/api/client'
import { ApiError, errorMessage, networkError } from '@/api/errors'
import { currentUserQuery } from '@/features/auth/current-user'
import type { BookDetail } from '@/features/book/queries'
import { isFull } from './db'
import {
  beginBook,
  CHUNK_SIZE,
  findBook,
  isComplete,
  keepAnnotations,
  putCover,
  removeBook,
  RemovedError,
  showWritten,
  writeChunk,
  type OfflineBook,
} from './library'
import { size as sizeText } from './size'

/** Sebanyak ini per permintaan: Safari menampung jawaban di memori bila perangkat lambat menulis. */
export const REQUEST_SIZE = 8 * CHUNK_SIZE
/** Tanpa satu byte pun selama ini, sambungannya dianggap putus. */
const STALL_MS = 30_000
const RETRY_MS = [1000, 3000, 10_000]
const CHECK_ONLINE_MS = 15_000

export type SaveState =
  | { phase: 'saving' }
  /** Dilanjutkan sendiri. */
  | { phase: 'waiting' }
  | { phase: 'failed'; message: string }

interface Job {
  state: SaveState
  controller: AbortController
}

const jobs = new Map<string, Job>()
const listeners = new Set<() => void>()
const nameOf = (user: number, id: number) => `${user}/${id}`

function setState(name: string, controller: AbortController, state: SaveState | null): void {
  // Sudah dibatalkan, dan mungkin dimulai lagi.
  if (jobs.get(name)?.controller !== controller) return
  if (state) jobs.set(name, { state, controller })
  else jobs.delete(name)
  listeners.forEach((notify) => notify())
}

export const saveStateOf = (user: number, id: number): SaveState | undefined =>
  jobs.get(nameOf(user, id))?.state

export const useSaveState = (user: number, id: number): SaveState | undefined =>
  useSyncExternalStore(
    (notify) => {
      listeners.add(notify)
      return () => void listeners.delete(notify)
    },
    () => saveStateOf(user, id),
  )

/** Pesan untuk pengguna; mencoba lagi sendiri tidak akan menolong. */
class SaveError extends Error {}

/**
 * Menyimpan buku di perangkat ini, dari tempat terakhir bila pernah terputus. `resume`: tidak diminta
 * pengguna sekarang, jadi hanya bila bukunya belum dibatalkan.
 */
export function saveBook(client: QueryClient, user: number, id: number, resume = false): void {
  const name = nameOf(user, id)
  const running = jobs.get(name)
  if (running && running.state.phase !== 'failed') return
  const controller = new AbortController()
  jobs.set(name, { state: { phase: 'saving' }, controller })
  listeners.forEach((notify) => notify())
  // Bila tab lain sedang menyimpannya, tab ini menggantikannya hanya bila yang itu ditutup.
  const locks = navigator.locks as LockManager | undefined
  const run = () => save(client, user, id, controller, resume)
  const result = locks
    ? locks.request(`agam.offline.save.${name}`, { signal: controller.signal }, run)
    : run()
  Promise.resolve(result).then(
    () => setState(name, controller, null),
    (error: unknown) => {
      if (controller.signal.aborted || error instanceof RemovedError)
        return setState(name, controller, null)
      setState(name, controller, { phase: 'failed', message: messageOf(error) })
    },
  )
}

/** Batal, atau menghapus yang sudah tersimpan. */
export async function forgetBook(user: number, id: number): Promise<void> {
  stopSaving(user, id)
  await removeBook(user, id)
}

/** Tanpa `id`: semua buku akun itu. Yang sudah tertulis tetap ada. */
export function stopSaving(user: number, id?: number): void {
  for (const [name, { controller }] of jobs) {
    if (id === undefined ? !name.startsWith(`${user}/`) : name !== nameOf(user, id)) continue
    jobs.delete(name)
    controller.abort()
  }
  listeners.forEach((notify) => notify())
}

function messageOf(error: unknown): string {
  if (error instanceof SaveError) return error.message
  if (error instanceof ApiError) return errorMessage(error)
  return 'Buku tidak bisa disimpan di perangkat ini.'
}

async function save(
  client: QueryClient,
  user: number,
  id: number,
  controller: AbortController,
  resume: boolean,
) {
  const { signal } = controller
  const name = nameOf(user, id)
  const state = (next: SaveState) => setState(name, controller, next)
  let failures = 0
  let received = -1
  for (;;) {
    try {
      const book = await begin(client, user, id, signal, resume)
      // Sejak ini tercatat, jadi bila hilang berarti dibatalkan.
      resume = true
      const progress = (now: OfflineBook) => {
        if (now.received > received) failures = 0
        received = now.received
        state({ phase: 'saving' })
      }
      let now = book
      while (!isComplete(now)) now = await saveNext(now, signal, progress)
      // Perubahan terakhir pada daftar, dan untuk tab lain.
      await showWritten(user, id, now)
      return
    } catch (error) {
      signal.throwIfAborted()
      if (isFull(error)) {
        // Sisa potongan hanya memenuhi perangkat, juga untuk catatan yang belum terkirim.
        await removeBook(user, id).catch(() => {})
        throw new SaveError('Memori perangkat penuh, jadi buku ini belum tersimpan.')
      }
      if (!mayPass(error)) throw error
      if (onlineManager.isOnline() && failures < RETRY_MS.length) {
        await pause(RETRY_MS[failures++], signal)
        continue
      }
      failures = 0
      state({ phase: 'waiting' })
      await untilOnline(signal)
      state({ phase: 'saving' })
    }
  }
}

class HttpError extends Error {
  readonly status: number
  constructor(status: number) {
    super(`HTTP ${status}`)
    this.status = status
  }
}

/** Jaringan, server yang sedang mati, atau alamat berkas yang kedaluwarsa. */
function mayPass(error: unknown): boolean {
  if (error instanceof ApiError || error instanceof HttpError)
    return error.status === 0 || error.status === 403 || error.status === 429 || error.status >= 500
  return error instanceof TypeError || (error instanceof DOMException && error.name === 'AbortError')
}

/** Mencocokkan versi berkasnya, dan menyimpan semua yang dibutuhkan untuk membacanya offline. */
async function begin(
  client: QueryClient,
  user: number,
  id: number,
  signal: AbortSignal,
  resume: boolean,
) {
  if (resume && !(await findBook(user, id))) throw new RemovedError()
  if (client.getQueryData(currentUserQuery.queryKey)?.id !== user) throw new RemovedError()
  const path = { params: { path: { bookId: id } }, signal }
  const [detail, annotations] = await Promise.all([
    unwrap(api.GET('/api/books/{bookId}', path)),
    unwrap(api.GET('/api/books/{bookId}/annotations', path)),
  ])
  const cover = await loadCover(detail, signal)
  const book = await beginBook(user, detail, resume)
  if (book.received === 0) await checkSpace(book)
  await putCover(user, id, cover)
  await keepAnnotations(user, id, annotations)
  await showWritten(user, id, book)
  return book
}

/** Sampulnya hiasan: tanpa itu bukunya tetap bisa dibaca. */
export async function loadCover({ cover_url }: BookDetail, signal: AbortSignal) {
  if (!cover_url) return null
  try {
    // Salinan dari `<img>` di cache HTTP tidak membawa header CORS.
    const response = await fetch(cover_url, { signal, cache: 'no-store' })
    if (!response.ok) return null
    return {
      type: response.headers.get('Content-Type') ?? 'image/jpeg',
      data: await response.arrayBuffer(),
    }
  } catch {
    signal.throwIfAborted()
    return null
  }
}

async function checkSpace({ user, id, size }: OfflineBook): Promise<void> {
  // Supaya browser tidak membuangnya saat ruang menipis. Tidak semua browser mengabulkannya.
  await navigator.storage?.persist?.().catch(() => false)
  const estimate = await navigator.storage?.estimate?.().catch(() => undefined)
  const { quota, usage } = estimate ?? {}
  if (quota === undefined || usage === undefined || quota - usage > size * 1.05) return
  await removeBook(user, id)
  throw new SaveError(
    `Ruang di perangkat tidak cukup. Buku ini butuh ${sizeText(size)}, sisanya ${sizeText(quota - usage)}.`,
  )
}

/** Satu permintaan. Alamat berkasnya selalu baru, jadi yang kedaluwarsa cukup diminta lagi. */
async function saveNext(
  book: OfflineBook,
  signal: AbortSignal,
  onProgress: (book: OfflineBook) => void,
): Promise<OfflineBook> {
  const begin = book.received
  const end = Math.min(begin + REQUEST_SIZE, book.size)
  const request = follow(signal)
  let timer = setTimeout(request.abort, STALL_MS)
  const alive = () => {
    clearTimeout(timer)
    timer = setTimeout(request.abort, STALL_MS)
  }
  try {
    const response = await fetch(`/api/books/${book.id}/file`, {
      headers: { Range: `bytes=${begin}-${end - 1}` },
      signal: request.signal,
      credentials: 'same-origin',
      cache: 'no-store',
    })
    if (response.status === 401) throw new ApiError({ ...SESSION_OVER })
    if (response.status === 404)
      throw new SaveError('Buku ini tidak lagi tersedia di perpustakaan.')
    if (!response.ok) throw new HttpError(response.status)
    const total = /\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '')?.[1]
    if (total && Number(total) !== book.size)
      throw new SaveError('Berkas di server tidak cocok dengan bukunya. Coba lagi nanti.')
    // Tanpa dukungan Range, server mengirim berkasnya dari awal.
    const skip = response.status === 206 ? 0 : begin
    let now = book
    for await (const chunk of chunksOf(response, skip, end - begin, alive)) {
      now = await writeChunk(now, chunk)
      onProgress(now)
    }
    if (now.received < end) throw networkError()
    return now
  } finally {
    clearTimeout(timer)
    request.release()
  }
}

const SESSION_OVER = {
  status: 401,
  code: 'unauthorized',
  message: 'Sesi Anda sudah berakhir. Masuk lagi untuk melanjutkan.',
} as const

/**
 * Isi jawaban dalam potongan sebesar yang ditulis; hanya satu yang ada di memori, dan tempatnya
 * dipakai lagi untuk yang berikutnya: `put` sudah menyalinnya saat dipanggil.
 */
async function* chunksOf(response: Response, skip: number, length: number, alive: () => void) {
  if (!response.body) throw networkError()
  const reader = response.body.getReader()
  let left = length
  const chunk = new Uint8Array(Math.min(CHUNK_SIZE, left))
  let filled = 0
  try {
    while (left > 0) {
      const { value, done } = await reader.read()
      if (done) return
      alive()
      let part = value
      if (skip > 0) {
        const skipped = Math.min(skip, part.byteLength)
        skip -= skipped
        part = part.subarray(skipped)
      }
      while (part.byteLength > 0 && left > 0) {
        const wanted = Math.min(CHUNK_SIZE, left)
        const taken = part.subarray(0, wanted - filled)
        chunk.set(taken, filled)
        filled += taken.byteLength
        part = part.subarray(taken.byteLength)
        if (filled < wanted) continue
        yield wanted === chunk.byteLength ? chunk.buffer : chunk.slice(0, wanted).buffer
        // Menulis juga butuh waktu, dan itu bukan salah jaringannya.
        alive()
        left -= filled
        filled = 0
      }
    }
  } finally {
    void reader.cancel().catch(() => {})
  }
}

/** Batal bersama `outer`, atau sendiri. `AbortSignal.any` baru ada di Safari 17.4. */
function follow(outer: AbortSignal) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (outer.aborted) abort()
  outer.addEventListener('abort', abort)
  return {
    signal: controller.signal,
    abort,
    release: () => outer.removeEventListener('abort', abort),
  }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason as Error)
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(signal.reason as Error)
    }, { once: true })
  })
}

async function untilOnline(signal: AbortSignal): Promise<void> {
  do {
    // Baru setiap kali: yang sudah batal tidak bisa menunggu lagi.
    const waiting = follow(signal)
    const onVisible = () => document.visibilityState === 'visible' && waiting.abort()
    window.addEventListener('online', waiting.abort)
    document.addEventListener('visibilitychange', onVisible)
    await pause(CHECK_ONLINE_MS, waiting.signal).catch(() => {})
    waiting.release()
    window.removeEventListener('online', waiting.abort)
    document.removeEventListener('visibilitychange', onVisible)
    signal.throwIfAborted()
  } while (!onlineManager.isOnline())
}
