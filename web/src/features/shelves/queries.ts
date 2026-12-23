import { queryOptions } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import type { components } from '@/api/schema'

export type Shelf = components['schemas']['Shelf']

export const shelfPath = (id: number) => `/shelves/${id}`

/** Semua rak yang boleh dilihat, jadi halaman satu rak pun cukup mencari di sini. */
export const shelvesQuery = queryOptions({
  queryKey: ['shelves'],
  queryFn: ({ signal }) => unwrap(api.GET('/api/shelves', { signal })).then(({ items }) => items),
  networkMode: 'always',
  // `networkMode` itu mematikannya, padahal perubahan yang gagal saat luring harus dicocokkan lagi.
  refetchOnReconnect: true,
})

/** Isi rak ikut dimuat ulang bersama semua daftar buku (`['books']`). */
export const shelfBooksKey = (shelfId: number) => ['books', 'shelf', shelfId]
