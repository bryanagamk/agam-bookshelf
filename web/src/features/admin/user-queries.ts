import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import { ApiError } from '@/api/errors'
import type { components } from '@/api/schema'
import { toast } from '@/components/toast'
import { currentUserQuery, type User } from '@/features/auth/current-user'
import { useSetUser } from '@/features/auth/use-set-user'

type UserCreate = components['schemas']['UserCreate']
type UserUpdate = components['schemas']['UserUpdate']

/** Selama ini berjalan dialognya tidak boleh tertutup: kata sandinya hanya ada di sana. */
export const savingUser = ['users', 'save']

const path = (userId: number) => ({ params: { path: { userId } } })

/** Semua halaman sekaligus, karena urutan tampilnya tidak sama dengan urutan server. */
export const usersQuery = queryOptions({
  queryKey: ['users'],
  queryFn: async ({ signal }) => {
    const users: User[] = []
    let cursor: string | undefined
    do {
      const query = { limit: 100, cursor }
      const page = await unwrap(api.GET('/api/users', { params: { query }, signal }))
      users.push(...page.items)
      cursor = page.next_cursor ?? undefined
    } while (cursor)
    return users
  },
  networkMode: 'always',
})

/** Dipakai semua tindakan di bawah: daftar dan peran sendiri bisa sudah berubah di tempat lain. */
export function useOnError() {
  const client = useQueryClient()
  return (error: unknown) => {
    if (!(error instanceof ApiError)) return
    if (error.status === 403) void client.invalidateQueries({ queryKey: currentUserQuery.queryKey })
    if (error.status === 404 || error.status === 409)
      void client.invalidateQueries({ queryKey: usersQuery.queryKey })
  }
}

export function useCreateUser() {
  const client = useQueryClient()
  return useMutation({
    mutationKey: savingUser,
    networkMode: 'always',
    // Kata sandinya tidak boleh tertinggal di cache.
    gcTime: 0,
    mutationFn: (body: UserCreate) => unwrap(api.POST('/api/users', { body })),
    onSuccess: () => void client.invalidateQueries({ queryKey: usersQuery.queryKey }),
    onError: useOnError(),
  })
}

export function useUpdateUser(id: number) {
  const client = useQueryClient()
  const setMe = useSetUser({ id })
  return useMutation({
    mutationKey: savingUser,
    networkMode: 'always',
    mutationFn: (body: UserUpdate) =>
      unwrap(api.PATCH('/api/users/{userId}', { ...path(id), body })),
    onSuccess: async (updated: User) => {
      // Di sini, bukan di dialog: admin yang melepas perannya sendiri langsung keluar dari halaman.
      toast.success('Perubahan disimpan')
      await client.cancelQueries({ queryKey: usersQuery.queryKey })
      client.setQueryData(usersQuery.queryKey, (old) =>
        old?.map((user) => (user.id === id ? updated : user)),
      )
      // Nama dan menu sendiri ikut berubah.
      if (client.getQueryData(currentUserQuery.queryKey)?.id === id) await setMe(() => updated)
    },
    onError: useOnError(),
  })
}

export function useResetPassword(id: number) {
  const client = useQueryClient()
  return useMutation({
    mutationKey: savingUser,
    networkMode: 'always',
    // Kata sandinya tidak boleh tertinggal di cache.
    gcTime: 0,
    mutationFn: (new_password: string) =>
      unwrap(
        api.POST('/api/users/{userId}/reset-password', { ...path(id), body: { new_password } }),
      ),
    onSuccess: () => {
      // Untuk akun sendiri sesinya sudah dicabut; dialognya membuka halaman login.
      const isMe = client.getQueryData(currentUserQuery.queryKey)?.id === id
      if (!isMe) void client.invalidateQueries({ queryKey: usersQuery.queryKey })
    },
    onError: useOnError(),
  })
}

export function useDeleteUser(id: number) {
  const client = useQueryClient()
  const onError = useOnError()
  return async () => {
    try {
      await unwrap(api.DELETE('/api/users/{userId}', path(id)))
    } catch (error) {
      // Admin lain lebih dulu menghapusnya: hasilnya sama.
      if (!(error instanceof ApiError && error.status === 404)) {
        onError(error)
        throw error
      }
    }
    void client.invalidateQueries({ queryKey: usersQuery.queryKey })
    // Rak dan anotasi publiknya ikut hilang.
    void client.invalidateQueries({ queryKey: ['shelves'] })
    void client.invalidateQueries({ queryKey: ['annotations'] })
  }
}
