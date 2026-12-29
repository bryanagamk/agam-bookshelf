import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useBeforeUnload, useBlocker } from 'react-router'
import { LOGIN_PATH } from '@/app/session'
import { guardLogout } from '@/lib/logout-guard'
import { careful } from '@/lib/preload'
import { warnBeforeUnload } from '@/lib/unsaved-work'

const loadDialog = () => careful(() => import('@/components/ConfirmDialog'))
type Dialog = Awaited<ReturnType<typeof loadDialog>>['ConfirmDialog']

const TITLE = 'Buang perubahan?'
const DESCRIPTION = 'Perubahan pada buku ini belum disimpan.'
/** Lebih lama dari ini, user mengira kliknya tidak berpengaruh. */
const DIALOG_TIMEOUT_MS = 1000

/** Bertanya sebelum ketikan hilang: pindah halaman, menutup tab, atau keluar dari akun. */
export function useLeaveWarning(isDirty: boolean): { allow: () => void; dialog: ReactNode } {
  const allowed = useRef(false)
  const [Dialog, setDialog] = useState<Dialog | null>(null)
  const [logout, setLogout] = useState<((discard: boolean) => void) | null>(null)
  const blocker = useBlocker(
    // Sesi yang habis tetap boleh membuka halaman login; keluar sendiri ditanya lewat `guardLogout`.
    ({ nextLocation }) => isDirty && !allowed.current && nextLocation.pathname !== LOGIN_PATH,
  )
  const isAsking = blocker.state === 'blocked' || logout !== null

  useBeforeUnload((event) => {
    if (isDirty) warnBeforeUnload(event)
  })
  useEffect(() => {
    if (!isDirty) return
    return guardLogout(() => new Promise((resolve) => setLogout(() => resolve)))
  }, [isDirty])
  // Halamannya hilang sebelum dijawab, mis. sesi habis.
  useEffect(() => () => logout?.(false), [logout])

  function answer(discard: boolean) {
    if (logout) {
      logout(discard)
      setLogout(null)
    } else if (discard) {
      allowed.current = true
      blocker.proceed?.()
    } else if (!allowed.current) {
      // Setelah "Buang", reset akan menahan lagi navigasi yang sedang berjalan.
      blocker.reset?.()
    }
  }

  useEffect(() => {
    // Gagal di sini tidak apa-apa: dicoba lagi saat dibutuhkan.
    loadDialog().then(
      (module) => setDialog(() => module.ConfirmDialog),
      () => {},
    )
  }, [])
  const needsFallback = isAsking && Dialog === null
  const latestAnswer = useRef(answer)
  useEffect(() => {
    latestAnswer.current = answer
  })
  useEffect(() => {
    if (!needsFallback) return
    let isDone = false
    // Bawaan browser, karena dialognya tidak bisa diunduh (koneksi putus, atau versi baru dipasang).
    const askBrowser = () => {
      if (isDone) return
      isDone = true
      latestAnswer.current(window.confirm(`${TITLE}\n\n${DESCRIPTION}`))
    }
    const timer = setTimeout(askBrowser, DIALOG_TIMEOUT_MS)
    loadDialog().then((module) => !isDone && setDialog(() => module.ConfirmDialog), askBrowser)
    return () => {
      isDone = true
      clearTimeout(timer)
    }
  }, [needsFallback])

  return {
    /** Panggil sebelum pindah halaman yang tidak perlu ditanyakan, mis. setelah menyimpan. */
    allow: () => {
      allowed.current = true
    },
    dialog: Dialog && (
      <Dialog
        open={isAsking}
        onClose={() => answer(false)}
        title={TITLE}
        description={DESCRIPTION}
        confirmLabel="Buang"
        cancelLabel="Lanjut mengedit"
        destructive
        onConfirm={() => answer(true)}
      />
    ),
  }
}
