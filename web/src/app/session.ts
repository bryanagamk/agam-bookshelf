import type { QueryClient } from '@tanstack/react-query'
import type { createBrowserRouter } from 'react-router'
import { markLoggedIn, setUnauthorizedHandler } from '@/api/client'
import { currentUserQuery, type User } from '@/features/auth/current-user'

type AppRouter = ReturnType<typeof createBrowserRouter>

export const LOGIN_PATH = '/login'
const RETURN_PARAM = 'next'

/** `/login?next=<halaman asal>`; dibaca kembali dengan `returnPath`. */
export function loginPath(from: { pathname: string; search?: string; hash?: string }): string {
  const target = from.pathname + (from.search ?? '') + (from.hash ?? '')
  return target === '/' ? LOGIN_PATH : `${LOGIN_PATH}?${RETURN_PARAM}=${encodeURIComponent(target)}`
}

/** Tujuan setelah login. Selain path internal selalu jatuh ke `/` (mencegah open redirect). */
export function returnPath(search: string): string {
  const raw = new URLSearchParams(search).get(RETURN_PARAM)
  if (!raw?.startsWith('/')) return '/'
  const base = 'http://internal.invalid'
  if (!URL.canParse(raw, base)) return '/'
  const url = new URL(raw, base)
  if (url.origin !== base || url.pathname.startsWith('//') || url.pathname === LOGIN_PATH)
    return '/'
  return url.pathname + url.search + url.hash
}

/** State riwayat di `/login`: user tadi masuk lalu sesinya habis, bukan baru datang. */
export interface LoginState {
  expired?: boolean
}

/** Panggil setelah login berhasil, sebelum pindah halaman. Tidak ada sisa data user sebelumnya. */
export function startSession(queryClient: QueryClient, user: User): void {
  markLoggedIn()
  queryClient.clear()
  queryClient.setQueryData(currentUserQuery.queryKey, user)
}

/** Session habis → halaman login, lalu buang cache agar data user lama tidak terlihat user berikutnya. */
export function connectSession(router: AppRouter, queryClient: QueryClient): () => void {
  return setUnauthorizedHandler(() => {
    // Beberapa request bisa gagal bersamaan; cukup satu redirect.
    const current = router.state.navigation.location ?? router.state.location
    if (current.pathname === LOGIN_PATH) return
    const state: LoginState = {
      expired: queryClient.getQueryData(currentUserQuery.queryKey) !== undefined,
    }
    void router
      .navigate(loginPath(current), { replace: true, state })
      .then(() => queryClient.clear())
  })
}
