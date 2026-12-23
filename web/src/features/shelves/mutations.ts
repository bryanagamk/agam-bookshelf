import {
  useMutation,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
  type QueryKey,
} from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import { ApiError, errorMessage } from '@/api/errors'
import type { components } from '@/api/schema'
import { toast } from '@/components/toast'
import { bookQuery } from '@/features/book/queries'
import { joinBurst } from './burst'
import { shelfBooksKey, shelvesQuery, type Shelf } from './queries'

type ShelfCreate = components['schemas']['ShelfCreate']
type ShelfUpdate = components['schemas']['ShelfUpdate']
type BookPages = InfiniteData<components['schemas']['BookPage']>

const path = (shelfId: number) => ({ params: { path: { shelfId } } })

const patchShelf = (client: QueryClient, id: number, change: (shelf: Shelf) => Shelf) =>
  client.setQueryData(shelvesQuery.queryKey, (old) =>
    old?.map((shelf) => (shelf.id === id ? change(shelf) : shelf)),
  )

/** 401 sudah diarahkan ke halaman login. */
export function showError(what: string, error: unknown) {
  if (error instanceof ApiError && error.code === 'unauthorized') return
  toast.error(`${what} ${errorMessage(error)}`)
}

export function useCreateShelf() {
  const client = useQueryClient()
  return useMutation({
    networkMode: 'always',
    mutationFn: (body: ShelfCreate) => unwrap(api.POST('/api/shelves', { body })),
    onSuccess: async (shelf) => {
      await client.cancelQueries(shelvesQuery)
      client.setQueryData(shelvesQuery.queryKey, (old) => old && [...old, shelf])
      void client.invalidateQueries(shelvesQuery)
    },
  })
}

/** Langsung terlihat; kembali seperti semula bila gagal. Pesan errornya milik pemanggil. */
export function useUpdateShelf({ id }: Shelf) {
  const client = useQueryClient()
  return useMutation({
    scope: { id: `shelf-${id}` },
    networkMode: 'always',
    mutationFn: (body: ShelfUpdate) =>
      unwrap(api.PATCH('/api/shelves/{shelfId}', { ...path(id), body })),
    onMutate: async (change) => {
      const joined = joinBurst(client, `shelf-${id}`, () => {
        const shelf = client.getQueryData(shelvesQuery.queryKey)?.find((item) => item.id === id)
        return shelf && { name: shelf.name, is_public: shelf.is_public }
      })
      await client.cancelQueries(shelvesQuery)
      patchShelf(client, id, (shelf) => ({ ...shelf, ...change }))
      return joined
    },
    onSuccess: ({ name, is_public }, _change, { burst }) => {
      burst.confirmed = { name, is_public }
    },
    onSettled: (_data, _error, _change, joined) => {
      // Jawaban di antara dua perubahan akan menampilkan keadaan lama sesaat.
      if (!joined?.leave()) return
      patchShelf(client, id, (shelf) => ({ ...shelf, ...joined.burst.confirmed }))
      void client.invalidateQueries(shelvesQuery)
    },
  })
}

export function useDeleteShelf({ id }: Shelf) {
  const client = useQueryClient()
  return {
    request: async () => {
      try {
        await unwrap(api.DELETE('/api/shelves/{shelfId}', path(id)))
      } catch (error) {
        // Sudah dihapus di perangkat lain: hasilnya sama.
        if (!(error instanceof ApiError && error.status === 404)) throw error
      }
    },
    /** Setelah halamannya ditinggalkan, supaya tidak sempat menjadi "tidak ditemukan". */
    forget: () => {
      client.setQueryData(shelvesQuery.queryKey, (old) => old?.filter((shelf) => shelf.id !== id))
      client.removeQueries({ queryKey: shelfBooksKey(id) })
      void client.invalidateQueries(shelvesQuery)
      void client.invalidateQueries({ queryKey: ['books'] })
    },
  }
}

const SHELF_BOOK = ['shelves', 'book']

/** Satu buku di satu rak. */
interface Saved {
  /** Menurut server. */
  inside: boolean
  /** Menurut layar. */
  shown: boolean
  /** Isi rak sebelum bukunya dikeluarkan. */
  lists: [QueryKey, BookPages | undefined][]
}

/** Menyimpan buku ke rak atau mengeluarkannya: langsung terlihat, dan dibatalkan bila gagal. */
export function useShelfBook(bookId: number) {
  const client = useQueryClient()
  const { queryKey } = bookQuery(bookId)

  function show(shelfId: number, state: Saved, on: boolean) {
    if (state.shown === on) return
    state.shown = on
    client.setQueryData(queryKey, (book) => {
      if (!book) return book
      const others = book.my_shelf_ids.filter((id) => id !== shelfId)
      return { ...book, my_shelf_ids: on ? [...others, shelfId] : others }
    })
    patchShelf(client, shelfId, (shelf) => ({
      ...shelf,
      book_count: Math.max(0, shelf.book_count + (on ? 1 : -1)),
    }))
  }

  return useMutation({
    mutationKey: SHELF_BOOK,
    // Berurutan: centang lalu batal centang tidak boleh saling mendahului.
    scope: { id: 'shelf-book' },
    networkMode: 'always',
    mutationFn: ({ shelf, on }: { shelf: Shelf; on: boolean }) => {
      const init = { params: { path: { shelfId: shelf.id, bookId } } }
      return unwrap(
        on
          ? api.POST('/api/shelves/{shelfId}/books/{bookId}', init)
          : api.DELETE('/api/shelves/{shelfId}/books/{bookId}', init),
      )
    },
    onMutate: async ({ shelf, on }) => {
      const joined = joinBurst<Saved>(client, `shelf-${shelf.id}-book-${bookId}`, () => {
        const inside = client.getQueryData(queryKey)?.my_shelf_ids.includes(shelf.id) ?? !on
        return { inside, shown: inside, lists: [] }
      })
      const state = joined.burst.confirmed
      const listKey = shelfBooksKey(shelf.id)
      await Promise.all([
        client.cancelQueries(shelvesQuery),
        client.cancelQueries({ queryKey, exact: true }),
        client.cancelQueries({ queryKey: listKey }),
      ])
      show(shelf.id, state, on)
      if (!on && state.lists.length === 0) {
        state.lists = client.getQueriesData<BookPages>({ queryKey: listKey })
        for (const [key, pages] of state.lists) {
          client.setQueryData(key, pages && filterBooks(pages, (id) => id !== bookId))
        }
      }
      return joined
    },
    onSuccess: (_data, { on }, { burst }) => {
      burst.confirmed.inside = on
    },
    onError: (error, { shelf, on }) =>
      showError(
        on ? `Belum tersimpan ke “${shelf.name}”.` : `Belum dikeluarkan dari “${shelf.name}”.`,
        error,
      ),
    onSettled: (_data, _error, { shelf }, joined) => {
      if (joined?.leave()) {
        const state = joined.burst.confirmed
        show(shelf.id, state, state.inside)
        for (const [key, before] of state.inside ? state.lists : []) {
          client.setQueryData<BookPages>(
            key,
            (now) => now && before && putBack(before, now, bookId),
          )
        }
      }
      // Jawaban di antara dua perubahan akan menampilkan keadaan lama sesaat.
      if (client.isMutating({ mutationKey: SHELF_BOOK }) > 1) return
      void client.invalidateQueries(shelvesQuery)
      void client.invalidateQueries({ queryKey, exact: true })
      void client.invalidateQueries({ queryKey: ['books', 'shelf'] })
    },
  })
}

const filterBooks = (list: BookPages, keep: (id: number) => boolean): BookPages => ({
  ...list,
  pages: list.pages.map((page) => ({ ...page, items: page.items.filter(({ id }) => keep(id)) })),
})

/** Di tempat semula, tanpa memunculkan lagi buku lain yang sementara itu juga dikeluarkan. */
function putBack(before: BookPages, now: BookPages, bookId: number): BookPages {
  const shown = new Set(now.pages.flatMap((page) => page.items.map(({ id }) => id)))
  const restored = filterBooks(before, (id) => id === bookId || shown.has(id))
  return { ...now, pages: [...restored.pages, ...now.pages.slice(before.pages.length)] }
}
