import type { QueryClient } from '@tanstack/react-query'
import type { createBrowserRouter } from 'react-router'
import { CHUNK_FAILED } from '@/app/chunk-failed'
import { mayReload, mayReloadOnce } from '@/lib/unsaved-work'

type AppRouter = ReturnType<typeof createBrowserRouter>

const CHECK_EVERY_MS = 5 * 60_000
/** Kegagalan berikutnya ikut menunggu pemeriksaan yang sedang berjalan. */
const CHECK_TIMEOUT_MS = 10_000
const READER = /^\/read\//

const buildIn = (html: string) => /<meta name="agam-build" content="(\w+)"/.exec(html)?.[1]

/**
 * Server yang bergantian menjawab dengan dua versi tidak boleh memutar. Tetapi versi yang ditarik
 * lalu dipasang lagi harus bisa sampai.
 */
const SAME_VERSION_EVERY_MS = 10 * 60_000
const mayReloadFor = (build: string) => mayReloadOnce(`versi ${build}`, SAME_VERSION_EVERY_MS)

/**
 * Aplikasi yang dibiarkan terbuka (di iPhone bisa berhari-hari) pindah ke versi baru saat pengguna
 * berpindah halaman: tidak pernah saat membaca, menyimpan, atau ada yang belum disimpan (`mayReload`).
 */
export function followUpdates(
  router: AppRouter,
  client: QueryClient,
  { reload = () => window.location.reload() } = {},
): () => void {
  const own = document.querySelector<HTMLMetaElement>('meta[name="agam-build"]')?.content
  if (!own) return () => {}
  /** Versi di server, bila berbeda dari halaman ini. */
  let newer: string | undefined
  let checkedAt = Date.now()

  async function check(force = false) {
    if (!force && Date.now() - checkedAt < CHECK_EVERY_MS) return
    checkedAt = Date.now()
    try {
      const response = await fetch('/', {
        cache: 'no-cache',
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      })
      const build = response.ok ? buildIn(await response.text()) : undefined
      newer = build && build !== own ? build : undefined
      const registration = await navigator.serviceWorker?.getRegistration()
      if (registration?.active) {
        if (newer) void registration.update().catch(() => {})
      }
      // Pemasangan pertama yang gagal tidak dicoba lagi oleh browser selama halaman ini terbuka. Tetapi
      // tanpa pendaftaran, padahal ada pengendalinya, berarti dimatikan dari server.
      else if (!navigator.serviceWorker?.controller) registerServiceWorker()
    } catch {
      // Offline: dicoba lagi nanti.
    }
  }

  let running: Promise<void> | undefined
  /** Satu berkas yang hilang bisa menggagalkan banyak yang menunggunya, mis. menu di setiap baris. */
  const checkFailure = () =>
    (running ??= check(true).finally(() => {
      running = undefined
    }))

  let path = router.state.location.pathname
  const stop = router.subscribe(({ navigation, location, historyAction, errors }) => {
    if (navigation.state !== 'idle') return
    const previous = path
    path = location.pathname
    const failed = Object.values(errors ?? {}).some(
      (error) => error instanceof Error && CHUNK_FAILED.test(error.message),
    )
    if (failed) {
      // Potongan halaman ini mungkin sudah tidak ada di server. Bila ada pekerjaan yang bisa hilang,
      // halaman galatnya sudah punya tombol "Muat ulang".
      void checkFailure().then(() => newer && mayReload(client) && mayReloadFor(newer) && reload())
      return
    }
    if (previous === path) return
    void check()
    const isSafe =
      historyAction === 'PUSH' &&
      // Posisi terakhir dan anotasi mungkin masih dikirim.
      !READER.test(previous) &&
      mayReload(client)
    if (newer && isSafe && mayReloadFor(newer)) reload()
  })

  // Juga dialog dan menu: bila potongannya hilang karena versi baru, perpindahan halaman berikutnya
  // memuat versi itu.
  const onFailed = () => {
    if (!newer) void checkFailure()
  }
  const onOnline = () => void check(true)
  const onVisible = () => {
    if (document.visibilityState === 'visible') void check()
  }
  window.addEventListener('vite:preloadError', onFailed)
  window.addEventListener('online', onOnline)
  document.addEventListener('visibilitychange', onVisible)
  return () => {
    stop()
    window.removeEventListener('vite:preloadError', onFailed)
    window.removeEventListener('online', onOnline)
    document.removeEventListener('visibilitychange', onVisible)
  }
}

/** `null` bila pemasangannya gagal. */
function activeOf(registration: ServiceWorkerRegistration): Promise<ServiceWorker | null> {
  const next = registration.installing ?? registration.waiting
  if (registration.active || !next) return Promise.resolve(registration.active)
  return new Promise((resolve) => {
    const check = () => {
      if (next.state !== 'activating' && next.state !== 'activated' && next.state !== 'redundant')
        return
      next.removeEventListener('statechange', check)
      resolve(next.state === 'redundant' ? null : next)
    }
    next.addEventListener('statechange', check)
    check()
  })
}

export function registerServiceWorker(): void {
  // `none`: berkas yang memutuskan versi tidak boleh datang dari cache browser.
  const worker = navigator.serviceWorker
  worker
    ?.register('/sw.js', { updateViaCache: 'none' })
    .then(async (registration) => {
      // Bukan `worker.ready`: sesudah `SERVICE_WORKER=off` itu tidak pernah selesai.
      const active = await activeOf(registration)
      // Service worker yang aktif selagi halaman ini masih dimuat tidak mengambil alih halaman ini.
      // Bila itu pengganti dari `SERVICE_WORKER=off`, pendaftaran barusan membatalkan pencabutannya;
      // pesan ini membuatnya mencabut diri lagi.
      if (!worker.controller) active?.postMessage('claim')
    })
    .catch(() => {
      // Diblokir atau tidak ada di server: aplikasi berjalan seperti biasa, hanya tanpa mode offline.
    })
}
