import type { QueryClient } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import { toast } from '@/components/toast'
import { currentUserQuery } from '@/features/auth/current-user'
import { canUpload } from '@/features/auth/roles'
import { guardLogout } from '@/lib/logout-guard'
import { setUnsavedWork, warnBeforeUnload } from '@/lib/unsaved-work'
import { put } from './put'
import { disconnectedError, NOT_ALLOWED } from './upload-error'
import { isActive, UploadQueue, type UploadItem } from './upload-queue'

/** Server memproses satu berkas pada satu waktu, paling lama 10 menit; admin lain bisa mengantre. */
const COMPLETE_TIMEOUT_MS = 20 * 60_000

let current: { userId: number; queue: UploadQueue; close: () => void } | null = null
/** Halaman unggah sedang tampil, jadi hasilnya tidak perlu diberitahukan lagi. */
let watched = false

export function setQueueWatched(value: boolean): void {
  watched = value
}

/** Satu antrean per user, yang tetap ada saat halamannya ditinggalkan. */
export function openQueue(client: QueryClient, userId: number): UploadQueue {
  if (current?.userId === userId) return current.queue
  closeQueue()

  let told = false
  const tellNotAllowed = () => {
    if (!told && !watched) toast.error(NOT_ALLOWED)
    told = true
  }
  const queue = new UploadQueue({
    readFirstPage: async (file, signal) => {
      // Dimuat saat dipakai, supaya halamannya tetap ringan.
      const { readFirstPage } = await import('./cover').catch(() => {
        throw disconnectedError()
      })
      return readFirstPage(file, signal)
    },
    put,
    createUpload: (body, signal) => unwrap(api.POST('/api/uploads', { body, signal })),
    completeUpload: (uploadId, body) => {
      const signal = AbortSignal.timeout(COMPLETE_TIMEOUT_MS)
      const params = { path: { uploadId } }
      return unwrap(api.POST('/api/uploads/{uploadId}/complete', { params, body, signal }), signal)
    },
    isCurrentUser: () => client.getQueryData(currentUserQuery.queryKey)?.id === userId,
    onForbidden: () => {
      tellNotAllowed()
      void client.invalidateQueries({ queryKey: currentUserQuery.queryKey })
    },
    onCreated: () => void client.invalidateQueries({ queryKey: ['books'] }),
  })
  const stopGuarding = guardWhileBusy(queue)
  // Sesi habis lalu masuk lagi: orang yang sama melanjutkan, orang lain tidak boleh melihatnya.
  const stopWatching = client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success') return
    if (event.query.queryHash !== JSON.stringify(currentUserQuery.queryKey)) return
    const user = client.getQueryData(currentUserQuery.queryKey)
    if (user?.id === userId && canUpload(user)) queue.resume()
    else {
      if (user?.id === userId && queue.getSnapshot().items.some(isActive)) tellNotAllowed()
      closeQueue()
    }
  })
  const close = () => {
    stopWatching()
    stopGuarding()
    queue.dispose()
  }
  current = { userId, queue, close }
  return queue
}

export function closeQueue(): void {
  current?.close()
  current = null
}

const LOGOUT_WARNING =
  'Unggahan belum selesai. Bila Anda keluar, sisanya berhenti sampai Anda masuk lagi di tab ini, dan hilang bila tab ini ditutup.\n\nTetap keluar?'

/**
 * Selama masih ada yang berjalan: tab tidak tertutup dan akun tidak keluar tanpa peringatan, dan
 * layar tidak terkunci.
 */
function guardWhileBusy(queue: UploadQueue): () => void {
  let busy = false
  let lock: WakeLockSentinel | null = null
  let stopAsking = () => {}

  const warn = (event: BeforeUnloadEvent) => {
    // Sudah keluar: tidak ada yang sedang berjalan sampai masuk lagi.
    if (queue.getSnapshot().hold?.reason !== 'session') warnBeforeUnload(event)
  }
  const keepAwake = async () => {
    if (!busy || lock || document.visibilityState !== 'visible') return
    try {
      const next = await navigator.wakeLock.request('screen')
      if (!busy || lock) return void next.release()
      lock = next
      // Browser melepasnya sendiri saat tab disembunyikan.
      next.addEventListener('release', () => {
        if (lock === next) lock = null
      })
    } catch {
      // Tidak didukung atau baterai lemah.
    }
  }
  const setBusy = (next: boolean) => {
    if (next === busy) return
    busy = next
    if (busy) {
      window.addEventListener('beforeunload', warn)
      document.addEventListener('visibilitychange', keepAwake)
      // Bawaan browser, seperti saat menutup tab: antreannya berjalan di halaman mana pun.
      stopAsking = guardLogout(() => Promise.resolve(window.confirm(LOGOUT_WARNING)))
      void keepAwake()
    } else {
      window.removeEventListener('beforeunload', warn)
      document.removeEventListener('visibilitychange', keepAwake)
      stopAsking()
      void lock?.release().catch(() => {})
    }
  }
  const stop = queue.subscribe(() => {
    const { items } = queue.getSnapshot()
    const wasBusy = busy
    setBusy(items.some(isActive))
    // Yang gagal atau dibatalkan masih bisa dicoba lagi dari daftar ini, tanpa memilih berkasnya lagi.
    setUnsavedWork('uploads', items.some(({ state }) => state.step !== 'done'))
    if (wasBusy && !busy && !watched) announce(items)
  })
  return () => {
    stop()
    setBusy(false)
    setUnsavedWork('uploads', false)
  }
}

function announce(items: readonly UploadItem[]): void {
  // Sudah diberitahukan tersendiri.
  if (items.some(({ state }) => state.step === 'failed' && state.message === NOT_ALLOWED)) return
  const failed = items.filter(({ state }) => state.step === 'failed').length
  const added = items.filter(({ state }) => state.step === 'done' && !state.duplicate).length
  if (failed > 0) toast.error(`${failed} PDF gagal diunggah. Lihat di halaman Unggah buku.`)
  else if (added > 0) toast.success(`Unggahan selesai: ${added} buku ditambahkan.`)
}
