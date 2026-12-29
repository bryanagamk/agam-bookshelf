import { onlineManager, type QueryClient } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import { ApiError } from '@/api/errors'
import { toast } from '@/components/toast'
import { annotationStore } from '@/features/annotations/data/store'
import type { BookAnnotations } from '@/features/annotations/data/types'
import { currentUserQuery } from '@/features/auth/current-user'
import type { BookDetail } from '@/features/book/queries'
import { refreshAchievements } from '@/features/achievements/queries'
import { ANSWER_TIMEOUT, isReading, sendQueued } from '@/features/reader/progress/send'
import { sendReads } from '@/features/reader/reading/send'
import { goneBooks, pendingBooks } from '@/lib/pending'
import { waitingReads } from '@/lib/read-pages'
import { dropOldPositions, markGone, unmarkGone } from './gone'
import {
  booksOf,
  findBook,
  isComplete,
  keepAnnotations,
  keepDetail,
  keptAnnotations,
  refresh,
  removeOthers,
  replaceAnnotations,
  replaceCover,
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

const download = () => AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
const getDetail = (id: number) =>
  unwrap(
    api.GET('/api/books/{bookId}', {
      params: { path: { bookId: id } },
      signal: AbortSignal.timeout(ANSWER_TIMEOUT),
    }),
  )

/** Kapan salinannya terakhir dicocokkan dengan server. */
const checkedAt = new Map<string, number>()

/** Bacaan yang belum terjawab selama ini tidak menahan posisi dan catatan. */
const READS_TIMEOUT_MS = 4000
/**
 * Sampul dan semua anotasi satu buku: jauh lebih besar dari sebuah posisi. Tanpa batas, satu yang
 * macet menghentikan sinkronisasi di tab ini untuk seterusnya.
 */
const DOWNLOAD_TIMEOUT_MS = 120_000
/**
 * Sesudah sebanyak ini, sisanya menunggu putaran berikutnya: server yang diam akan membuat setiap buku
 * menunggu sampai habis waktunya. Lebih dari satu, karena penyebabnya bisa satu buku saja.
 */
const MAX_FAILURES = 2

/** Menunggu paling lama selama ini. Pekerjaannya tidak dihentikan. */
async function waitFor(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms)
  })
  try {
    await Promise.race([work, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Mengirim semua yang dibuat saat offline. Halaman yang dibaca lebih dulu, dan tanpa menanyakan
 * bukunya, karena bukunya boleh sudah tidak ada. `reads`: apakah ada bacaan yang terkirim. Itu bisa
 * baru diketahui sesudah yang lain; kirimannya tidak dihentikan atau diulang.
 */
export async function sendAll(client: QueryClient, user: number): Promise<{ reads: Promise<boolean> }> {
  const reads =
    signedIn(client) === user ? sendReads(client, user).catch(() => false) : Promise.resolve(false)
  await waitFor(reads, READS_TIMEOUT_MS)
  await sendBooks(client, user)
  return { reads }
}

/**
 * Sisanya, per buku. Berhenti di kegagalan pertama yang bukan penolakan: yang lain juga tidak akan
 * sampai.
 */
async function sendBooks(client: QueryClient, user: number): Promise<void> {
  dropOldPositions(user)
  const waiting = [...pendingBooks(user)].filter(([, { changes }]) => changes > 0).map(([id]) => id)
  for (const id of new Set([...waiting, ...goneBooks(user).keys()])) {
    const wasGone = goneBooks(user).has(id)
    if (signedIn(client) !== user) return
    try {
      await getDetail(id)
      // Tadinya privat: yang menunggu untuknya bisa dikirim lagi.
      if (wasGone) unmarkGone(user, id)
      // Buku yang sedang terbuka mengirim posisinya sendiri.
      if (!isReading(id)) await sendQueued(client, user, id)
      // Salinannya harus memuat yang dikirim ini.
      checkedAt.delete(`${user}/${id}`)
      // Yang macet di buku ini tidak menahan posisi di buku berikutnya.
      await waitFor(annotationStore(client, user, id).retryUnsaved(true), ANSWER_TIMEOUT)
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
  // Juga bila hanya posisi bacanya yang menunggu: berguna lagi bila bukunya terlihat lagi.
  if (pendingBooks(user).has(id)) markGone(user, id, title)
  const { changes = 0, drafts = 0 } = pendingBooks(user, true).get(id) ?? {}
  // Penyimpanan yang diblokir tidak menghalangi buku berikutnya.
  await forgetBook(user, id).catch(() => {})
  const text = `“${title}” tidak lagi tersedia di perpustakaan`
  if (changes + drafts > 0) toast.error(`${text}. Yang belum terkirim dari Anda ada di Profil.`)
  else if (book) toast.info(`${text}, jadi salinan offline-nya juga dihapus.`)
}

/**
 * Posisi, anotasi, dan judul dari perangkat lain juga harus ada saat offline nanti. Sampul terakhir:
 * alamatnya dialihkan ke penyimpanan di host lain, dan bila host itu diam, sisanya sudah tersimpan.
 */
async function refreshBooks(client: QueryClient, user: number): Promise<void> {
  const changedCovers: BookDetail[] = []
  let failures = 0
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
      if (signedIn(client) !== user) return
      await keepDetail(user, id, detail)
      if (detail.cover_url !== book.detail.cover_url) changedCovers.push(detail)
      const signal = download()
      try {
        if (await refreshAnnotations(client, user, id, signal)) checkedAt.set(name, Date.now())
      } catch (error) {
        if (!isUnreachable(error)) throw error
        // Yang habis waktu dicoba lagi nanti, supaya di putaran berikutnya buku lain mendapat giliran.
        if (signal.aborted) checkedAt.set(name, Date.now())
        if (++failures >= MAX_FAILURES) break
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) await bookIsGone(user, id)
      else {
        // Sampul yang sudah diketahui tetap dicoba, tetapi hanya sampai satu yang habis waktu.
        failures = MAX_FAILURES
        break
      }
    }
  }
  for (const detail of changedCovers) {
    if (signedIn(client) !== user) return
    try {
      const cover = await loadCover(detail, download())
      // Yang tidak bisa diunduh dicoba lagi nanti; sampai itu yang lama tetap dipakai.
      if (cover || !detail.cover_url) await replaceCover(user, detail.id, detail.cover_url, cover)
    } catch {
      if (++failures >= MAX_FAILURES) return
    }
  }
}

/** Highlight, catatan, dan bookmark di buku ini yang hanya ada di perangkat. */
function unsentOf(user: number, id: number): string {
  try {
    return ['highlights', 'notes', 'changes']
      .map((kind) => localStorage.getItem(`agam.reader.${kind}.${user}.${id}`))
      .join()
  } catch {
    return '' // penyimpanan diblokir
  }
}

/**
 * `false` bila jawaban server mungkin tidak memuat yang ditulis di perangkat ini selagi ia ditanya,
 * atau sesudah ini masih ada yang dikirim: maka salinannya belum tentu yang terbaru.
 */
async function refreshAnnotations(
  client: QueryClient,
  user: number,
  id: number,
  signal: AbortSignal,
): Promise<boolean> {
  const { queryKey } = annotationStore(client, user, id)
  const startedAt = Date.now()
  const unsent = unsentOf(user, id)
  const old = await keptAnnotations(user, id)
  const options = { params: { path: { bookId: id } }, signal }
  const annotations = await unwrap(api.GET('/api/books/{bookId}/annotations', options))
  if (signedIn(client) !== user || unsentOf(user, id) !== unsent) return false
  // Berubah di tab ini: `keepSoon` menyimpan yang terakhir.
  if ((client.getQueryState(queryKey)?.dataUpdatedAt ?? -Infinity) >= startedAt) return false
  // Berubah di tab lain, yang menyimpannya sendiri.
  const isKept = await replaceAnnotations(user, id, old, annotations)
  return isKept && !pendingBooks(user).get(id)?.changes
}

/** Dijalankan sekali per tab: menjaga salinan di perangkat dan server tetap sama. */
export function startSync(client: QueryClient): () => void {
  let running = false
  let wanted = false

  const refreshIfSent = (user: number) => (isSent: boolean) => {
    if (isSent && signedIn(client) === user) refreshAchievements(client)
  }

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
        const sent = await sendAll(client, user).catch(ignore)
        void sent?.reads.then(refreshIfSent(user))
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
    // Selama membaca hanya itu yang menunggu: tidak perlu mencocokkan semua buku.
    else if (onlineManager.isOnline() && waitingReads(user).length > 0)
      void sendReads(client, user).then(refreshIfSent(user), ignore)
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
