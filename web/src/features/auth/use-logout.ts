import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import { api, unwrap } from '@/api/client'
import { ApiError, errorMessage } from '@/api/errors'
import { LOGIN_PATH } from '@/app/session'
import { toast } from '@/components/toast'
import { endSession } from './current-user'

export function useLogout() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => unwrap(api.POST('/api/auth/logout')),
    onSuccess: async () => {
      endSession()
      // Cache dibuang setelah pindah, supaya halaman lama tidak sempat memuat ulang datanya.
      await navigate(LOGIN_PATH)
      queryClient.clear()
    },
    onError: (error) => {
      // Akun sudah berganti di tab lain; tab ini sedang memuat ulang identitasnya.
      if (error instanceof ApiError && error.code === 'session_changed') return
      toast.error(`Belum keluar. ${errorMessage(error)}`)
    },
  })
}
