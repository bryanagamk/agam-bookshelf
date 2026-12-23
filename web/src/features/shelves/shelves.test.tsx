import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { Toaster } from '@/components/Toaster'
import { currentUserQuery, type User } from '@/features/auth/current-user'
import type { Book } from '@/features/book/book'
import { Component as BookDetailPage } from '@/features/book/BookDetailPage'
import { Component as CatalogPage } from '@/features/catalog/CatalogPage'
import { server } from '@/mocks/node'
import type { Shelf } from './queries'
import { Component as ShelfPage } from './ShelfPage'
import { Component as ShelvesPage } from './ShelvesPage'

const ME = { id: 1, display_name: 'Agam' }
const SITI = { id: 2, display_name: 'Siti' }
const book = (id: number, title: string): Book => ({
  id,
  title,
  authors: ['Ratna Wulandari'],
  tags: [],
  series: null,
  series_index: null,
  language: 'id',
  published_year: 2020,
  page_count: 200,
  cover_url: `/api/books/${id}/cover?v=1`,
  progress: null,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
})
const BOOKS = [book(1, 'Peta Rempah'), book(2, 'Laut Biru'), book(3, 'Kota Lama')]
type Stored = Omit<Shelf, 'is_owner' | 'book_count'> & { books: number[] }

let shelves: Stored[]
/** Perubahan yang diterima server. */
let changes: string[]
/** Menahan jawaban perubahan, untuk melihat layar sebelum server menjawab. */
let gate: Promise<void>
let refuse: (() => Response) | null

const fail = (status: number, code: string) => () =>
  HttpResponse.json({ error: { code, message: `Pesan ${code}` } }, { status })
const shown = ({ books, ...shelf }: Stored): Shelf => ({
  ...shelf,
  is_owner: shelf.owner.id === ME.id,
  book_count: books.length,
})
const find = (id: unknown) => shelves.find((shelf) => shelf.id === Number(id))

/** Mencatat perubahan, menunggu `gate`, lalu menolaknya atau menjalankannya. */
async function change(text: string, apply: () => Response) {
  changes.push(text)
  const refused = refuse
  await gate
  return refused ? refused() : apply()
}
const done = () => new HttpResponse(null, { status: 204 })
function hold() {
  let release = () => {}
  gate = new Promise((resolve) => (release = resolve))
  return () => {
    release()
    gate = Promise.resolve()
  }
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  changes = []
  gate = Promise.resolve()
  refuse = null
  shelves = [
    { id: 1, name: 'Favorit', is_public: false, owner: ME, books: [1, 2, 3] },
    { id: 2, name: 'Bacaan malam', is_public: false, owner: ME, books: [] },
    { id: 3, name: 'Pilihan Siti', is_public: true, owner: SITI, books: [2] },
  ]
  server.use(
    http.get('*/api/books/continue-reading', () => HttpResponse.json({ items: [] })),
    http.get('*/api/books', () => HttpResponse.json({ items: BOOKS, next_cursor: null })),
    http.get('*/api/books/:id', ({ params }) =>
      HttpResponse.json({
        ...BOOKS.find(({ id }) => id === Number(params.id))!,
        description: '',
        isbn: '',
        publisher: '',
        file_size_bytes: 1000,
        file_sha256: '0'.repeat(64),
        my_annotation_counts: { bookmarks: 0, highlights: 0, notes: 0 },
        my_shelf_ids: shelves
          .filter(({ owner, books }) => owner === ME && books.includes(Number(params.id)))
          .map(({ id }) => id),
      }),
    ),
    http.get('*/api/shelves', () => HttpResponse.json({ items: shelves.map(shown) })),
    http.get('*/api/shelves/:id/books', ({ params }) => {
      const inside = find(params.id)?.books ?? []
      const items = BOOKS.filter(({ id }) => inside.includes(id))
      return HttpResponse.json({ items, next_cursor: null })
    }),
    http.post('*/api/shelves', async ({ request }) => {
      const body = (await request.json()) as { name: string; is_public: boolean }
      return change(`buat ${body.name} ${body.is_public}`, () => {
        const shelf: Stored = { ...body, id: 9, owner: ME, books: [] }
        shelves.push(shelf)
        return HttpResponse.json(shown(shelf), { status: 201 })
      })
    }),
    http.patch('*/api/shelves/:id', async ({ params, request }) => {
      const body = (await request.json()) as Partial<Shelf>
      return change(`ubah ${String(params.id)} ${JSON.stringify(body)}`, () =>
        HttpResponse.json(shown(Object.assign(find(params.id)!, body))),
      )
    }),
    http.delete('*/api/shelves/:id', ({ params }) =>
      change(`hapus ${String(params.id)}`, () => {
        shelves = shelves.filter(({ id }) => id !== Number(params.id))
        return done()
      }),
    ),
    http.post('*/api/shelves/:id/books/:book', ({ params }) =>
      change(`+${String(params.id)}/${String(params.book)}`, () => {
        find(params.id)!.books.push(Number(params.book))
        return done()
      }),
    ),
    http.delete('*/api/shelves/:id/books/:book', ({ params }) =>
      change(`-${String(params.id)}/${String(params.book)}`, () => {
        const shelf = find(params.id)!
        shelf.books = shelf.books.filter((id) => id !== Number(params.book))
        return done()
      }),
    ),
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
  server.resetHandlers()
})
afterAll(() => server.close())

function open(path: string) {
  const client = createQueryClient()
  client.setDefaultOptions({ queries: { retry: false } })
  client.setQueryData(currentUserQuery.queryKey, { ...ME, role: 'reader' } as User)
  const router = createMemoryRouter(
    [
      { path: '/', element: <CatalogPage /> },
      { path: '/books/:bookId', element: <BookDetailPage /> },
      { path: '/shelves', element: <ShelvesPage /> },
      { path: '/shelves/:shelfId', element: <ShelfPage /> },
    ],
    { initialEntries: [path] },
  )
  render(
    <QueryClientProvider client={client}>
      <main id="main" tabIndex={-1}>
        <RouterProvider router={router} />
      </main>
      <Toaster />
    </QueryClientProvider>,
  )
  return router
}
const click = async (role: string, name: string | RegExp) =>
  userEvent.click(await screen.findByRole(role, { name }))
const saveMenu = (title: string) => click('button', `Simpan “${title}” ke rak`)
const choice = (name: string) => screen.findByRole('menuitemcheckbox', { name })
const checked = async (name: string) => (await choice(name)).getAttribute('aria-checked')
const titles = () =>
  within(screen.getByRole('list', { name: 'Buku' }))
    .getAllByRole('listitem')
    .map((item) => BOOKS.find(({ title }) => item.textContent.includes(title))?.title)
const heading = (name: string) => screen.findByRole('heading', { level: 1, name })

describe('saving a book from the catalog', () => {
  it('ticks only own shelves, before the server answers', async () => {
    open('/')
    await saveMenu('Laut Biru')
    expect(await checked('Favorit')).toBe('true')
    expect(await checked('Bacaan malam')).toBe('false')
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Pilihan Siti' })).toBeNull()

    const release = hold()
    await userEvent.click(await choice('Bacaan malam'))
    await waitFor(async () => expect(await checked('Bacaan malam')).toBe('true'))
    expect(find(2)!.books).toEqual([])
    release()
    await waitFor(() => expect(find(2)!.books).toEqual([2]))
    expect(await checked('Bacaan malam')).toBe('true')
  })

  it('unticks it again and says so when it fails', async () => {
    open('/')
    await saveMenu('Laut Biru')
    refuse = fail(500, 'internal')
    const release = hold()
    await userEvent.click(await choice('Bacaan malam'))
    await waitFor(async () => expect(await checked('Bacaan malam')).toBe('true'))
    release()
    await waitFor(async () => expect(await checked('Bacaan malam')).toBe('false'))
    expect(
      (await screen.findAllByText(/Belum tersimpan ke “Bacaan malam”/)).length,
    ).toBeGreaterThan(0)
  })

  it('sends quick changes in order', async () => {
    open('/')
    await saveMenu('Laut Biru')
    const release = hold()
    await userEvent.click(await choice('Bacaan malam'))
    await waitFor(async () => expect(await checked('Bacaan malam')).toBe('true'))
    await userEvent.click(await choice('Bacaan malam'))
    await waitFor(async () => expect(await checked('Bacaan malam')).toBe('false'))
    expect(changes).toEqual(['+2/2'])
    release()
    await waitFor(() => expect(changes).toEqual(['+2/2', '-2/2']))
    await waitFor(() => expect(find(2)!.books).toEqual([]))
    expect(await checked('Bacaan malam')).toBe('false')
  })

  it('saves into a new shelf', async () => {
    open('/')
    await saveMenu('Kota Lama')
    await click('menuitem', 'Rak baru…')
    await userEvent.type(await screen.findByLabelText('Nama rak'), 'Sejarah')
    await click('button', 'Buat rak')
    await waitFor(() => expect(changes).toEqual(['buat Sejarah false', '+9/3']))
  })
})

describe('saving a book from its own page', () => {
  it('names the shelves it is in', async () => {
    open('/books/2')
    await heading('Laut Biru')
    const fact = async () => (await screen.findByText('Di rak')).parentElement!.textContent
    await waitFor(async () => expect(await fact()).toContain('Favorit'))
    await click('button', 'Simpan ke rak')
    await userEvent.click(await choice('Bacaan malam'))
    await waitFor(() => expect(find(2)!.books).toEqual([2]))
    await userEvent.keyboard('{Escape}')
    await waitFor(async () => expect(await fact()).toContain('Bacaan malam'))
  })
})

describe('an own shelf', () => {
  it('drops a book at once and puts it back in place when that fails', async () => {
    open('/shelves/1')
    await heading('Favorit')
    await screen.findByText('Laut Biru')
    refuse = fail(500, 'internal')
    const release = hold()
    await saveMenu('Laut Biru')
    await click('menuitem', 'Keluarkan dari rak ini')
    await waitFor(() => expect(titles()).toEqual(['Peta Rempah', 'Kota Lama']))
    screen.getByText(/^2 buku ·/)
    release()
    await waitFor(() => expect(titles()).toEqual(['Peta Rempah', 'Laut Biru', 'Kota Lama']))
    await screen.findByText(/^3 buku ·/)
  })

  it('switches to public at once and back when that fails', async () => {
    open('/shelves/1')
    const toggle = await screen.findByRole('switch', { name: 'Publik' })
    refuse = fail(500, 'internal')
    const release = hold()
    await userEvent.click(toggle)
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'))
    screen.getByText(/Terlihat oleh pembaca lain/)
    release()
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'))
    refuse = null
    await userEvent.click(toggle)
    await waitFor(() => expect(find(1)!.is_public).toBe(true))
  })

  it('can be renamed, but not to a name already used', async () => {
    open('/shelves/1')
    await click('button', 'Kelola rak')
    await click('menuitem', 'Ganti nama')
    const name = await screen.findByLabelText('Nama rak')
    await userEvent.clear(name)
    await userEvent.type(name, 'Bacaan malam')
    refuse = fail(409, 'duplicate')
    await click('button', 'Simpan')
    await screen.findByText('Anda sudah punya rak dengan nama ini.')
    refuse = null
    await userEvent.type(name, ' minggu')
    await click('button', 'Simpan')
    await heading('Bacaan malam minggu')
    expect(changes.at(-1)).toBe('ubah 1 {"name":"Bacaan malam minggu"}')
  })

  it('leads back to the list after deleting it', async () => {
    const router = open('/shelves/1')
    await click('button', 'Kelola rak')
    await click('menuitem', 'Hapus rak…')
    await click('button', 'Hapus rak')
    await heading('Rak')
    expect(router.state.location.pathname).toBe('/shelves')
    await screen.findByRole('link', { name: /Bacaan malam/ })
    expect(screen.queryByRole('link', { name: /Favorit/ })).toBeNull()
  })

  it('stays when deleting fails', async () => {
    open('/shelves/1')
    await click('button', 'Kelola rak')
    await click('menuitem', 'Hapus rak…')
    refuse = fail(500, 'internal')
    await click('button', 'Hapus rak')
    await waitFor(() => expect(changes).toEqual(['hapus 1']))
    await within(screen.getByRole('alertdialog')).findByRole('alert')
  })
})

describe("another reader's shelf", () => {
  it('is read-only', async () => {
    open('/shelves/3')
    await heading('Pilihan Siti')
    await screen.findByText(/Rak milik Siti/)
    await screen.findByText('Laut Biru')
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Kelola rak' })).toBeNull()
    // Menyimpannya ke rak sendiri tetap boleh.
    await saveMenu('Laut Biru')
    await choice('Favorit')
    expect(screen.queryByRole('menuitem', { name: 'Keluarkan dari rak ini' })).toBeNull()
  })

  it('disappears once it is no longer shared', async () => {
    shelves = shelves.filter(({ id }) => id !== 3)
    open('/shelves/3')
    await screen.findByRole('heading', { name: 'Rak tidak ditemukan' })
  })
})

describe('the list of shelves', () => {
  it('creates a public shelf and opens it', async () => {
    const router = open('/shelves')
    await click('button', 'Rak baru')
    await click('button', 'Buat rak')
    await screen.findByText('Beri nama raknya.')
    await userEvent.type(screen.getByLabelText('Nama rak'), '  Sejarah ')
    await click('switch', 'Publik')
    await click('button', 'Buat rak')
    await heading('Sejarah')
    expect(changes).toEqual(['buat Sejarah true'])
    expect(router.state.location.pathname).toBe('/shelves/9')
    await screen.findByText('Rak ini masih kosong')
  })

  it('offers a retry', async () => {
    server.use(http.get('*/api/shelves', fail(500, 'internal'), { once: true }))
    open('/shelves')
    await click('button', 'Coba lagi')
    const own = within(await screen.findByRole('region', { name: 'Rak saya' }))
    expect(own.getAllByRole('link')).toHaveLength(2)
    const others = within(screen.getByRole('region', { name: 'Dari pembaca lain' }))
    others.getByRole('link', { name: /Pilihan Siti.*1 buku · Siti/ })
  })
})
