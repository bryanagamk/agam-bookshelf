import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import { api, unwrap } from '@/api/client'
import { ApiError, errorMessage } from '@/api/errors'
import { LOGIN_PATH } from '@/app/session'
import { toast } from '@/components/toast'
import { mayLogOut } from '@/lib/logout-guard'
import { endSession } from './current-user'

export function useLogout() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      if (!(await mayLogOut())) return false
      await unwrap(api.POST('/api/auth/logout'))
      return true
    },
    onSuccess: async (isLoggedOut) => {
      if (!isLoggedOut) return
      endSession()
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
}
