import { useQueryClient } from '@tanstack/react-query'
import { currentUserQuery, type User } from './current-user'
import { storeAccount } from './session-marker'

/** Request `getMe` yang masih berjalan tidak boleh menimpa hasil perubahan ini. */
export function useSetUser({ id }: Pick<User, 'id'>) {
  const queryClient = useQueryClient()
  return async (update: (user: User) => User) => {
    const checking = queryClient.isFetching(currentUserQuery) > 0
    await queryClient.cancelQueries(currentUserQuery)
    const old = queryClient.getQueryData(currentUserQuery.queryKey)
    const next = old && update(old)
    const sameUser = old?.id === id && next?.id === id
    if (sameUser) {
      queryClient.setQueryData(currentUserQuery.queryKey, next)
      storeAccount(next)
    }
    // Pengecekan identitas yang dibatalkan di atas tetap harus terjadi.
    if (checking || !sameUser) await queryClient.invalidateQueries(currentUserQuery)
  }
}
