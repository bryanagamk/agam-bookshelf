import { queryOptions, useQuery } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import { useCurrentUser } from '@/features/auth/current-user'

/** Rak otomatis berisi buku unggahan sendiri. Rak di server beralamat angka, jadi tidak bertabrakan. */
export const MY_BOOKS_SHELF = '/shelves/mine'
export const MY_BOOKS = 'Buku Saya'

/** Dimuat ulang bersama semua daftar buku (`['books']`), jadi juga setelah mengunggah atau menghapus. */
const hasUploadsQuery = queryOptions({
  queryKey: ['books', 'has-uploads'],
  queryFn: async ({ signal }) => {
    const query = { uploaded_by_me: true, limit: 1 }
    const { items } = await unwrap(api.GET('/api/books', { params: { query }, signal }))
    return items.length > 0
  },
})

/** Apakah rak "Buku Saya" ada: hanya untuk kontributor, dan hanya bila ada isinya. */
export function useMyBooksShelf() {
  const isContributor = useCurrentUser().data?.role === 'contributor'
  const { data, error, isLoading, isFetching, refetch } = useQuery({
    ...hasUploadsQuery,
    enabled: isContributor,
  })
  return {
    exists: isContributor && data === true,
    isLoading,
    error: isContributor && data === undefined ? error : null,
    isFetching,
    refetch,
  }
}
