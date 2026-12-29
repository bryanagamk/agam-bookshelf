import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { useEffect } from 'react'
import { createBrowserRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { useBootEnd } from '@/app/boot'
import { createQueryClient } from '@/app/query-client'
import { routes } from '@/app/routes'
import { connectSession } from '@/app/session'
import { watchTheme } from '@/app/theme'
import { Toaster } from '@/components/Toaster'
import { watchConnection } from '@/lib/connection'
import '@/pwa/install'

// TanStack Query menganggap browser online sampai ada event; aplikasi bisa dibuka saat offline.
onlineManager.setOnline(navigator.onLine)
const queryClient = createQueryClient()
const router = createBrowserRouter(routes)
connectSession(router, queryClient)
watchConnection(async () => {
  const signal = AbortSignal.timeout(10_000)
  return (await fetch('/healthz', { method: 'HEAD', cache: 'no-store', signal })).status
})
const whenLoaded = (start: () => void) => {
  if (document.readyState === 'complete') start()
  else window.addEventListener('load', start, { once: true })
}
if (import.meta.env.MODE !== 'test')
  whenLoaded(
    () =>
      void import('@/features/offline/sync').then(
        ({ startSync }) => startSync(queryClient),
        () => {}, // dicoba lagi saat aplikasi dibuka lagi
      ),
  )
if (import.meta.env.PROD) {
  // Setelah halaman pertama tampil: mode offline tidak boleh memperlambatnya.
  whenLoaded(
    () =>
      void import('@/pwa/updates').then(
        ({ followUpdates, registerServiceWorker }) => {
          followUpdates(router, queryClient)
          registerServiceWorker()
        },
        () => {}, // dicoba lagi saat aplikasi dibuka lagi
      ),
  )
}

export default function App() {
  useEffect(watchTheme, [])
  useBootEnd()
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <Toaster />
    </QueryClientProvider>
  )
}
