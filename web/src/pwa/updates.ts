import type { QueryClient } from '@tanstack/react-query'
import type { createBrowserRouter } from 'react-router'
import { CHUNK_FAILED } from '@/app/chunk-failed'
import { mayReload } from '@/lib/unsaved-work'

type AppRouter = ReturnType<typeof createBrowserRouter>

const CHECK_EVERY_MS = 5 * 60_000
const RELOADED_KEY = 'agam.reloaded'
const READER = /^\/read\//

const buildIn = (html: string) => /<meta name="agam-build" content="(\w+)"/.exec(html)?.[1]

/** Cukup sekali per versi: server yang bergantian menjawab dengan dua versi tidak boleh memutar. */
function mayReloadFor(build: string): boolean {
  try {
    if (sessionStorage.getItem(RELOADED_KEY) === build) return false
    sessionStorage.setItem(RELOADED_KEY, build)
    return true
  } catch {
    return false
  }
}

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
      const response = await fetch('/', { cache: 'no-cache' })
      const build = response.ok ? buildIn(await response.text()) : undefined
      newer = build && build !== own ? build : undefined
      if (newer) void (await navigator.serviceWorker?.getRegistration())?.update().catch(() => {})
    } catch {
      // Offline: dicoba lagi nanti.
    }
  }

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
      void check(true).then(() => newer && mayReload(client) && mayReloadFor(newer) && reload())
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

  const onOnline = () => void check(true)
  const onVisible = () => {
    if (document.visibilityState === 'visible') void check()
  }
  window.addEventListener('online', onOnline)
  document.addEventListener('visibilitychange', onVisible)
  return () => {
    stop()
    window.removeEventListener('online', onOnline)
    document.removeEventListener('visibilitychange', onVisible)
  }
}

export function registerServiceWorker(): void {
  // `none`: berkas yang memutuskan versi tidak boleh datang dari cache browser.
  navigator.serviceWorker?.register('/sw.js', { updateViaCache: 'none' }).catch(() => {
    // Diblokir atau tidak ada di server: aplikasi berjalan seperti biasa, hanya tanpa mode offline.
  })
}
