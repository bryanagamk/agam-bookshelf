import {
  infiniteQueryOptions,
  useMutation,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import { ApiError } from '@/api/errors'
import type { components } from '@/api/schema'

type Schemas = components['schemas']
export type Review = Schemas['Review']
export type ReviewSummary = Schemas['ReviewSummary']
type ReviewPage = Schemas['ReviewPage']
type ReviewSave = Schemas['ReviewSave']

const PAGE_SIZE = 10

export const reviewsQuery = (bookId: number) =>
  infiniteQueryOptions({
    // Tidak diawali `books`: perubahan progres atau rak tidak perlu memuatnya lagi.
    queryKey: ['reviews', bookId],
    queryFn: ({ pageParam, signal }) =>
      unwrap(
        api.GET('/api/books/{bookId}/reviews', {
          params: { path: { bookId }, query: { limit: PAGE_SIZE, cursor: pageParam } },
          signal,
        }),
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    // Orang lain juga menulis.
    staleTime: 0,
    networkMode: 'always',
  })

/** Hasilnya langsung tampil; ringkasannya menyusul dari server. */
function useChangePages(bookId: number) {
  const client = useQueryClient()
  const { queryKey } = reviewsQuery(bookId)
  return async (change: (page: ReviewPage) => ReviewPage) => {
    await client.cancelQueries({ queryKey })
    client.setQueryData(
      queryKey,
      (old: InfiniteData<ReviewPage, string | undefined> | undefined) =>
        old && { ...old, pages: old.pages.map(change) },
    )
    void client.invalidateQueries({ queryKey })
    // Bisa disaring menurut rata-ratanya.
    void client.invalidateQueries({ queryKey: ['books', 'list'] })
    void client.invalidateQueries({ queryKey: ['books', 'shelf'] })
  }
}

/** `onSaved` juga dipanggil bila halamannya sudah ditinggalkan. */
export function useSaveReview(bookId: number, onSaved: () => void) {
  const changePages = useChangePages(bookId)
  return useMutation({
    networkMode: 'always',
    mutationFn: (body: ReviewSave) =>
      unwrap(api.PUT('/api/books/{bookId}/reviews/mine', { params: { path: { bookId } }, body })),
    onSuccess: async (saved) => {
      await changePages((page) => ({
        ...page,
        mine: saved,
        items: page.items.map((item) => (item.id === saved.id ? saved : item)),
      }))
      onSaved()
    },
  })
}

export function useDeleteReview(bookId: number) {
  const changePages = useChangePages(bookId)
  return async (reviewId: number) => {
    try {
      await unwrap(api.DELETE('/api/reviews/{reviewId}', { params: { path: { reviewId } } }))
    } catch (error) {
      // Sudah dihapus lebih dulu, mis. oleh pemiliknya atau admin: hasilnya sama.
      if (!(error instanceof ApiError && error.status === 404)) throw error
    }
    await changePages((page) => ({
      ...page,
      mine: page.mine?.id === reviewId ? null : page.mine,
      items: page.items.filter((item) => item.id !== reviewId),
    }))
  }
}
