import { onlineManager, type QueryClient } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import { ApiError } from '@/api/errors'
import { toast } from '@/components/toast'
import { annotationStore } from '@/features/annotations/data/store'
import type { BookAnnotations } from '@/features/annotations/data/types'
import { currentUserQuery } from '@/features/auth/current-user'
import type { BookDetail } from '@/features/book/queries'
import { progressQueue } from '@/features/reader/progress/queue'
import { isReading, sendQueued } from '@/features/reader/progress/send'
import { goneBooks, pendingBooks } from '@/lib/pending'
import { markGone, unmarkGone } from './gone'
import {
  booksOf,
  findBook,
  isComplete,
  keepAnnotations,
  keepDetail,
  putCover,
  refresh,
  removeOthers,
} from './library'
import { forgetBook, loadCover, saveBook, saveStateOf } from './saver'
import { savedIds } from './saved'
import { finishWiping } from './wipe'

/** Selama masih ada yang belum terkirim, juga bila server hanya sesekali menjawab. */
const AGAIN_MS = 60_000
/** Salinan buku yang lebih baru dari ini tidak dimuat lagi. */
const FRESH_MS = 10 * 60_000
const SETTLE_MS = 500

const ignore = () => {}

const isUnreachable = (error: unknown) =>
  !(error instanceof ApiError) || error.status === 0 || error.status >= 500 || error.status === 401

/** Akun yang sudah dipastikan server; `undefined` selama belum. */
function signedIn(client: QueryClient): number | undefined {
  const user = client.getQueryData(currentUserQuery.queryKey)
  return user && !user.unverified ? user.id : undefined
}

const getDetail = (id: number) =>
  unwrap(api.GET('/api/books/{bookId}', { params: { path: { bookId: id } } }))

/** Kapan salinannya terakhir dicocokkan dengan server. */
const checkedAt = new Map<string, number>()

/**
 * Mengirim semua yang dibuat saat offline, per buku. Berhenti di kegagalan pertama yang bukan
 * penolakan: sisanya juga tidak akan sampai.
 */
export async function sendAll(client: QueryClient, user: number): Promise<void> {
  for (const [id, { changes }] of pendingBooks(user)) {
    const wasGone = goneBooks(user).has(id)
    if (changes === 0 && !wasGone) continue
    if (signedIn(client) !== user) return
    try {
      await getDetail(id)
      // Tadinya privat: yang menunggu untuknya bisa dikirim lagi.
      if (wasGone) unmarkGone(user, id)
      // Buku yang sedang terbuka mengirim posisinya sendiri.
      if (!isReading(id)) await sendQueued(client, user, id)
      await annotationStore(client, user, id).retryUnsaved(true)
      checkedAt.delete(`${user}/${id}`)
    } catch (error) {
      if (isUnreachable(error)) return
      if (!wasGone && error instanceof ApiError && error.status === 404) await bookIsGone(user, id)
    }
  }
}

/** Dihapus di server, atau dibuat privat. Salinannya ikut dihapus, tetapi tulisan yang belum terkirim tidak. */
function bookIsGone(user: number, id: number): Promise<void> {
  const name = `${user}/${id}`
  // Halaman bukunya dan sinkronisasi bisa mengetahuinya bersamaan; cukup diberitahukan sekali.
  let work = leaving.get(name)
  if (!work) {
    work = forgetGone(user, id).finally(() => leaving.delete(name))
    leaving.set(name, work)
  }
  return work
}
const leaving = new Map<string, Promise<void>>()

async function forgetGone(user: number, id: number): Promise<void> {
  const book = await findBook(user, id).catch(() => undefined)
  const title = book?.detail.title ?? `Buku ${id}`
  // Di mana pengguna berhenti membaca tidak ada gunanya lagi.
  const queue = progressQueue(user)
  const position = queue.get(id)
  if (position) queue.remove(id, position)
  const { changes = 0, drafts = 0 } = pendingBooks(user).get(id) ?? {}
  if (changes + drafts > 0) markGone(user, id, title)
  // Penyimpanan yang diblokir tidak menghalangi buku berikutnya.
  await forgetBook(user, id).catch(() => {})
  const text = `“${title}” tidak lagi tersedia di perpustakaan`
  if (changes + drafts > 0) toast.error(`${text}. Yang belum terkirim dari Anda ada di Profil.`)
  else if (book) toast.info(`${text}, jadi salinan offline-nya juga dihapus.`)
}

/** Posisi, anotasi, dan judul dari perangkat lain juga harus ada saat offline nanti. */
async function refreshBooks(client: QueryClient, user: number): Promise<void> {
  for (const book of await booksOf(user)) {
    const { id } = book
    const name = `${user}/${id}`
    const isWhole = isComplete(book)
    const state = saveStateOf(user, id)
    if (!isWhole && state && state.phase !== 'failed') continue
    if (isWhole && Date.now() - (checkedAt.get(name) ?? -Infinity) < FRESH_MS) continue
    if (signedIn(client) !== user) return
    try {
      const detail = await getDetail(id)
      // Diminta pengguna, tetapi terputus; atau berkasnya sudah lain.
      if (!isWhole || detail.file_sha256 !== book.sha) {
        saveBook(client, user, id, true)
        continue
      }
      if (detail.cover_url !== book.detail.cover_url)
        await putCover(user, id, await loadCover(detail, new AbortController().signal))
      const path = { params: { path: { bookId: id } } }
      const annotations = await unwrap(api.GET('/api/books/{bookId}/annotations', path))
      if (signedIn(client) !== user) return
      await keepDetail(user, id, detail)
      await keepAnnotations(user, id, annotations)
      checkedAt.set(name, Date.now())
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) await bookIsGone(user, id)
      else return
    }
  }
}

/** Dijalankan sekali per tab: menjaga salinan di perangkat dan server tetap sama. */
export function startSync(client: QueryClient): () => void {
  let running = false
  let wanted = false

  async function run() {
    const user = signedIn(client)
    if (user === undefined || !onlineManager.isOnline()) return
    wanted = true
    if (running) return
    running = true
    try {
      while (wanted) {
        wanted = false
        // Masing-masing sendiri: penyimpanan buku yang diblokir atau rusak tidak boleh menahan yang
        // lain, terutama antrean, yang ada di localStorage.
        await finishWiping().catch(ignore)
        // Buku akun lain. Yang belum ia kirim tetap menunggunya di localStorage.
        await removeOthers(user).catch(ignore)
        await sendAll(client, user).catch(ignore)
        await refreshBooks(client, user).catch(ignore)
        await refresh(user, false).catch(ignore)
      }
    } finally {
      running = false
    }
  }

  // Yang berubah selama online langsung ikut tersimpan.
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  function keepSoon(user: number, book: number) {
    const name = `${user}/${book}`
    clearTimeout(timers.get(name))
    timers.set(
      name,
      setTimeout(() => {
        timers.delete(name)
        if (signedIn(client) !== user) return
        const store = annotationStore(client, user, book)
        if (store.isDetached) return
        // Selama dikirim, cache-nya memuat yang belum tentu sampai.
        if (store.isBusy) return keepSoon(user, book)
        const data = client.getQueryData<BookAnnotations>(store.queryKey)
        if (data) void keepAnnotations(user, book, data).catch(() => {})
      }, SETTLE_MS),
    )
  }

  let known = signedIn(client)
  const stopCache = client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated') return
    const [scope, first, second] = event.query.queryKey
    if (event.action.type === 'error') {
      // Baru dibuka, dan ternyata sudah dihapus atau dibuat privat. 404 dari yang lain, mis. proxy, tidak berkode ini.
      const { error } = event.action
      const user = signedIn(client)
      const isDetail = scope === 'books' && event.query.queryKey.length === 2
      if (user === undefined || !isDetail || !savedIds(user).has(Number(first))) return
      if (error instanceof ApiError && error.status === 404 && error.code === 'not_found')
        void bookIsGone(user, Number(first))
      return
    }
    if (event.action.type !== 'success') return
    if (scope === currentUserQuery.queryKey[0]) {
      const user = signedIn(client)
      if (user !== known && user !== undefined) void run()
      known = user
      return
    }
    const user = signedIn(client)
    if (user === undefined) return
    if (scope === 'annotations' && first === user && savedIds(user).has(Number(second)))
      keepSoon(user, Number(second))
    else if (scope === 'books' && event.query.queryKey.length === 2 && savedIds(user).has(Number(first)))
      void keepDetail(user, Number(first), event.query.state.data as BookDetail).catch(() => {})
  })
  const onOnline = () => {
    // Selagi terputus, bukunya bisa saja dihapus atau dibuat privat.
    checkedAt.clear()
    void run()
  }
  const onVisible = () => {
    if (document.visibilityState === 'visible') void run()
  }
  const timer = setInterval(() => {
    const user = signedIn(client)
    if (user === undefined || document.visibilityState !== 'visible') return
    const gone = goneBooks(user)
    if ([...pendingBooks(user)].some(([id, { changes }]) => changes > 0 && !gone.has(id))) void run()
  }, AGAIN_MS)
  window.addEventListener('online', onOnline)
  document.addEventListener('visibilitychange', onVisible)
  void run()
  return () => {
    stopCache()
    clearInterval(timer)
    timers.forEach(clearTimeout)
    window.removeEventListener('online', onOnline)
    document.removeEventListener('visibilitychange', onVisible)
  }
}
