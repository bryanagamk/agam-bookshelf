import type { QueryClient } from '@tanstack/react-query'
import type { createBrowserRouter } from 'react-router'
import { CHUNK_FAILED } from '@/app/chunk-failed'
import { reloadPage } from '@/lib/reload'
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

const TOUCHES = ['pointerdown', 'keydown', 'wheel', 'input'] as const

/**
 * Service worker membuka aplikasi dari salinan di perangkat, jadi sesudah deploy yang tampil dulu versi
 * lama. Halaman yang belum disentuh pindah begitu versi barunya lengkap di perangkat, yang lain (di
 * iPhone bisa terbuka berhari-hari) saat pengguna berpindah halaman. Tidak pernah saat membaca,
 * menyimpan, atau ada yang belum disimpan (`mayReload`).
 */
export function followUpdates(
  router: AppRouter,
  client: QueryClient,
  { reload = (build: string) => void reloadPage({ build }) } = {},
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
  /** Bersama: satu berkas yang hilang bisa menggagalkan banyak yang menunggunya, mis. menu di setiap baris. */
  const checkNow = () =>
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
      void checkNow().then(() => newer && mayReload(client) && mayReloadFor(newer) && reload(newer))
      return
    }
    if (previous === path) return
    void check()
    const isSafe =
      historyAction === 'PUSH' &&
      // Posisi terakhir dan anotasi mungkin masih dikirim.
      !READER.test(previous) &&
      mayReload(client)
    if (newer && isSafe && mayReloadFor(newer)) reload(newer)
  })

  let isTouched = false
  const onTouch = () => {
    isTouched = true
  }
  /** Sebelum berkas ini termuat pun pengguna bisa sudah menyentuhnya. */
  const isInUse = () => isTouched || navigator.userActivation?.hasBeenActive === true
  /**
   * Hanya sesudah service worker barunya mengambil alih. Versi yang dikembalikan (rollback) sudah ada di
   * perangkat sebelum itu, dan memuat ulang selagi service worker-nya diganti, juga oleh
   * `SERVICE_WORKER=off`, bisa menggagalkan semua berkas halamannya.
   */
  async function takeStored() {
    if (!newer) await checkNow()
    if (!newer || !(await caches.match('/', { cacheName: `agam-app-${newer}` }))) return
    if (isInUse() || READER.test(path) || router.state.navigation.state !== 'idle') return
    if (mayReload(client) && mayReloadFor(newer)) reload(newer)
  }
  const worker = navigator.serviceWorker
  let hadController = Boolean(worker?.controller)
  /**
   * Service worker barunya bisa sudah mengambil alih sebelum ini berjalan, tanpa `controllerchange` lagi.
   * Hanya bila yang bertugas memang versi itu: lihat `takeStored`. Versi sebelum AB-074 tidak menjawab.
   */
  async function takeMissed() {
    await checkNow()
    if (!newer) return
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = ({ data }) => {
      if (data === newer) void takeStored().catch(() => {})
    }
    worker.controller?.postMessage({ type: 'version' }, [port2])
  }
  if (hadController) void takeMissed()
  const onController = () => {
    // Yang pertama hanya mengambil alih halaman yang memasangnya.
    if (hadController) void takeStored().catch(() => {})
    hadController = true
  }

  // Juga dialog dan menu: bila potongannya hilang karena versi baru, perpindahan halaman berikutnya
  // memuat versi itu.
  const onFailed = () => {
    if (!newer) void checkNow()
  }
  const onOnline = () => void check(true)
  const onVisible = () => {
    if (document.visibilityState === 'visible') void check()
  }
  window.addEventListener('vite:preloadError', onFailed)
  window.addEventListener('online', onOnline)
  document.addEventListener('visibilitychange', onVisible)
  worker?.addEventListener('controllerchange', onController)
  for (const type of TOUCHES) window.addEventListener(type, onTouch, { capture: true, passive: true })
  return () => {
    stop()
    window.removeEventListener('vite:preloadError', onFailed)
    window.removeEventListener('online', onOnline)
    document.removeEventListener('visibilitychange', onVisible)
    worker?.removeEventListener('controllerchange', onController)
    for (const type of TOUCHES) window.removeEventListener(type, onTouch, { capture: true })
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
