import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import { api, unwrap } from '@/api/client'
import { errorMessage } from '@/api/errors'
import { LOGIN_PATH } from '@/app/session'
import { toast } from '@/components/toast'

export function useLogout() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => unwrap(api.POST('/api/auth/logout')),
    onSuccess: async () => {
      // Cache dibuang setelah pindah, supaya halaman lama tidak sempat memuat ulang datanya.
      await navigate(LOGIN_PATH)
      queryClient.clear()
    },
    onError: (error) => toast.error(`Belum keluar. ${errorMessage(error)}`),
  })
}
