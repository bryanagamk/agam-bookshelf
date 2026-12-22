import { useEffect, useRef } from 'react'
import { Outlet, ScrollRestoration, useLocation, useNavigation } from 'react-router'

/** Membungkus semua route: skip link, indikator pindah halaman, dan pemulihan scroll/fokus. */
export function RootLayout() {
  const navigating = useNavigation().state !== 'idle'
  useFocusOnNavigation()
  return (
    <>
      <a
        href="#main"
        onClick={(event) => {
          event.preventDefault()
          document.getElementById('main')?.focus()
        }}
        className="fixed top-2 left-2 z-50 -translate-y-20 rounded-lg bg-primary px-4 py-3 text-primary-foreground focus:translate-y-0"
      >
        Lewati ke konten utama
      </a>
      {navigating && (
        <div aria-hidden className="fixed inset-x-0 top-0 z-50 h-0.5 animate-pulse bg-primary" />
      )}
      <Outlet />
      <ScrollRestoration />
    </>
  )
}

/** Tanpa ini fokus tertinggal di tautan lama dan pembaca layar tidak tahu halaman berganti. */
function useFocusOnNavigation() {
  const { pathname } = useLocation()
  const previous = useRef(pathname)
  useEffect(() => {
    if (previous.current === pathname) return
    previous.current = pathname
    const main = document.getElementById('main')
    // Jangan merebut fokus dari autoFocus milik halaman baru.
    if (main && !main.contains(document.activeElement)) main.focus({ preventScroll: true })
  }, [pathname])
}
