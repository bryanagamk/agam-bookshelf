import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import { ApiError } from '@/api/errors'
import type { components } from '@/api/schema'
import { useOnError } from './user-queries'

export type Invitation = components['schemas']['Invitation']
export type NewInvitation = components['schemas']['InvitationCreated']

/** Hanya yang masih bisa dipakai. */
export const invitationsQuery = queryOptions({
  queryKey: ['invitations'],
  queryFn: async ({ signal }) => (await unwrap(api.GET('/api/invitations', { signal }))).items,
  networkMode: 'always',
})

export function useCreateInvitation() {
  const client = useQueryClient()
  return useMutation({
    networkMode: 'always',
    // Linknya tidak boleh tertinggal di cache.
    gcTime: 0,
    mutationFn: (label: string) => unwrap(api.POST('/api/invitations', { body: { label } })),
    onSuccess: () => void client.invalidateQueries({ queryKey: invitationsQuery.queryKey }),
    onError: useOnError(),
  })
}

export function useWithdrawInvitation() {
  const client = useQueryClient()
  const onError = useOnError()
  return async (invitationId: number) => {
    try {
      await unwrap(
        api.DELETE('/api/invitations/{invitationId}', { params: { path: { invitationId } } }),
      )
    } catch (error) {
      // Dibatalkan admin lain atau baru saja dipakai: daftar penggunanya ikut dimuat ulang.
      onError(error)
      if (!(error instanceof ApiError && error.status === 404)) throw error
    } finally {
      void client.invalidateQueries({ queryKey: invitationsQuery.queryKey })
    }
  }
}
