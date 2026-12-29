import { onlineManager, useMutation, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { api, unwrap } from '@/api/client'
import { ApiError, errorMessage, networkError } from '@/api/errors'
import { LOGIN_PATH } from '@/app/session'
import { toast } from '@/components/toast'
import { mayLogOut } from '@/lib/logout-guard'
import { pendingTotal } from '@/lib/pending'
import { careful } from '@/lib/preload'
import { currentUserQuery, endSession } from './current-user'
import { writeLeaving } from './leaving'

/** Yang hilang dari perangkat ini bila akunnya keluar. */
export interface Losses {
  changes: number
  drafts: number
  books: number
}

/** Server pasti belum mengeluarkannya. 401 `unauthorized`: justru sudah. */
const isRefusal = ({ status, code }: ApiError) =>
  code === 'session_changed' || (status >= 400 && status < 500 && status !== 401 && status !== 408)

/** Pemanggilnya menampilkan `losses` sebagai pertanyaan, dan menjawabnya dengan `answer`. */
export function useLogout() {
  const [losses, setLosses] = useState<Losses | null>(null)
  const [wasAsked, setWasAsked] = useState(false)
  const answerRef = useRef<(leave: boolean) => void>(() => {})
  const ask = (next: Losses) =>
    new Promise<boolean>((resolve) => {
      answerRef.current = (leave) => {
        setLosses(null)
        resolve(leave)
      }
      setLosses(next)
      setWasAsked(true)
    })
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { mutate, isPending } = useMutation({
    mutationFn: async () => {
      if (!(await mayLogOut())) return null
      if (!onlineManager.isOnline()) throw networkError()
      const user = queryClient.getQueryData(currentUserQuery.queryKey)?.id
      // Bila kodenya tidak bisa dimuat, buku offline dihapus saat akun lain masuk.
      const offline = await import('@/features/offline/leave').catch(() => null)
      if (user !== undefined) {
        const lost = (await offline?.beforeLeaving(queryClient, user)) ?? {
          ...pendingTotal(user),
          books: 0,
        }
        if (lost.changes + lost.drafts + lost.books > 0) {
          // Pertanyaannya harus bisa tampil; bila tidak, jangan keluar.
          await careful(() => import('@/app/LogoutQuestion')).catch(() => {
            throw networkError()
          })
          if (!(await ask(lost))) return null
        }
      }
      // Bila jawabannya hilang, server mungkin sudah mengakhiri sesinya: itu baru terlihat nanti.
      if (user !== undefined && offline) writeLeaving({ user, queue: offline.queueState(user) })
      await unwrap(api.POST('/api/auth/logout')).catch((error: unknown) => {
        if (error instanceof ApiError && isRefusal(error)) writeLeaving(null)
        throw error
      })
      return () => {
        writeLeaving(null)
        if (user !== undefined) void offline?.wipe(user).catch(() => {})
      }
    },
    onSuccess: async (wipe) => {
      if (!wipe) return
      endSession()
      wipe()
      // Cache dibuang setelah pindah, supaya halaman lama tidak sempat memuat ulang datanya.
      await navigate(LOGIN_PATH)
      queryClient.clear()
    },
    onError: (error) => {
      // Sesi sudah berakhir: pengguna sedang diarahkan ke halaman login. `session_changed` tetap
      // diberitahukan: browser ini masih masuk, dengan akun lain.
      if (error instanceof ApiError && error.code === 'unauthorized') return
      if (error instanceof ApiError && error.code === 'network_error') {
        // Cookie sesi hanya bisa dihapus oleh server, jadi jangan pura-pura sudah keluar.
        toast.error('Belum keluar. Keluar butuh internet, karena sesi Anda diakhiri di server.')
        return
      }
      toast.error(`Belum keluar. ${errorMessage(error)}`)
    },
  })
  return {
    ...{ mutate, isPending, losses, wasAsked },
    answer: (leave: boolean) => answerRef.current(leave),
  }
}
