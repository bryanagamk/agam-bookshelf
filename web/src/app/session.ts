import type { QueryClient } from '@tanstack/react-query'
import type { createBrowserRouter } from 'react-router'
import { setSessionCheck, setUnauthorizedHandler } from '@/api/client'
import { toast } from '@/components/toast'
import { confirmSession, currentUserQuery, recheckSession } from '@/features/auth/current-user'
import { settleLeaving } from '@/features/auth/leaving'
import { storeAccount, watchSessionMarker } from '@/features/auth/session-marker'

type AppRouter = ReturnType<typeof createBrowserRouter>

export const LOGIN_PATH = '/login'
/** Undangan: `/invite#<token>`. */
export const INVITE_PATH = '/invite'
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
  /** User baru saja mengganti kata sandinya sendiri, yang mencabut semua sesinya. */
  passwordChanged?: boolean
}

/**
 * Menjaga satu user per tab, untuk semua halaman:
 * - sesi habis → halaman login, lalu cache dibuang;
 * - tab lain masuk atau keluar → identitas dimuat ulang (`currentUserQuery` membuang data user lama);
 * - permintaan yang mengubah data ditahan bila tab ini sudah usang.
 */
export function connectSession(router: AppRouter, queryClient: QueryClient): () => void {
  const stopChecking = setSessionCheck(() => confirmSession(queryClient))
  const stopWatching = watchSessionMarker(() => recheckSession(queryClient))
  const stopHandling = setUnauthorizedHandler(() => {
    // Sesinya habis: aplikasi tidak boleh terbuka lagi dengan akun ini tanpa internet.
    storeAccount(null)
    settleLeaving(null)
    // Beberapa request bisa gagal bersamaan; cukup satu redirect.
    const current = router.state.navigation.location ?? router.state.location
    if (current.pathname === LOGIN_PATH || current.pathname === INVITE_PATH) return
    const state: LoginState = {
      expired: queryClient.getQueryData(currentUserQuery.queryKey) !== undefined,
    }
    toast.dismiss()
    void router
      .navigate(loginPath(current), { replace: true, state })
      .then(() => queryClient.clear())
  })
  return () => {
    stopChecking()
    stopWatching()
    stopHandling()
  }
}
