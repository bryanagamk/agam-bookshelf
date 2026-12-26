import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { currentUserQuery, type User } from '@/features/auth/current-user'
import { server } from '@/mocks/node'
import { Component as UserAnnotationsPage } from './UserAnnotationsPage'
import { Component as UserPage } from './UserPage'
import { Component as UserShelfPage } from './UserShelfPage'

const person = (id: number, display_name: string, role: User['role']): User => ({
  id,
  display_name,
  email: `${display_name.toLowerCase()}@example.com`,
  role,
  password_change_suggested: false,
  created_at: '2026-12-02T09:15:00Z',
})
const agam = person(1, 'Agam', 'admin')
const budi = person(2, 'Budi', 'reader')

const book = (id: number, title: string) => ({
  id,
  title,
  cover_url: null,
  page_count: 200,
})
const reading = (id: number, title: string, status: string, page: number, percentage: number) => ({
  book: book(id, title),
  progress: {
    book_id: id,
    page,
    percentage,
    status,
    client_updated_at: '2026-12-20T05:00:00Z',
    updated_at: '2026-12-20T05:00:00Z',
  },
})
const shelf = (id: number, name: string, is_public: boolean, book_count: number) => ({
  id,
  name,
  is_public,
  book_count,
  is_owner: false,
  owner: { id: 2, display_name: 'Budi' },
})
const times = {
  created_at: '2026-12-20T05:00:00Z',
  updated_at: '2026-12-20T05:00:00Z',
}
const LONG_NOTE = `Awal ${'kata '.repeat(200)}akhir`

const failure = (status: number, code: string) =>
  HttpResponse.json({ error: { code, message: `Pesan ${code}` } }, { status })
const list = (items: unknown[]) => HttpResponse.json({ items, next_cursor: null })

let requests: string[]
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  requests = []
  server.events.on('request:start', ({ request }) => {
    requests.push(`${request.method} ${new URL(request.url).pathname}`)
  })
  server.use(
    http.get('*/api/users/1', () => HttpResponse.json(agam)),
    http.get('*/api/users/2', () => HttpResponse.json(budi)),
    http.get('*/api/users/9', () => failure(404, 'not_found')),
    http.get('*/api/users/2/reading', () =>
      list([
        reading(1, 'Sedang', 'reading', 50, 25.2),
        reading(2, 'Tamat', 'finished', 200, 100),
        reading(3, 'Ditandai', 'unread', 1, 0),
      ]),
    ),
    http.get('*/api/users/2/shelves', () =>
      HttpResponse.json({
        items: [shelf(7, 'Rahasia', false, 1), shelf(8, 'Umum', true, 0)],
      }),
    ),
    http.get('*/api/users/2/shelves/7/books', () =>
      list([{ book: book(4, 'Tersimpan'), progress: null }]),
    ),
    http.get('*/api/users/2/shelves/8/books', () => list([])),
    http.get('*/api/users/2/annotations/books', () =>
      HttpResponse.json({
        items: [
          {
            book: book(1, 'Sedang'),
            counts: { bookmarks: 1, highlights: 2, notes: 2 },
          },
        ],
      }),
    ),
    http.get('*/api/books/1', () =>
      HttpResponse.json({
        ...book(1, 'Sedang'),
        authors: ['Penulis'],
        progress: null,
      }),
    ),
    http.get('*/api/users/2/books/1/annotations', () =>
      HttpResponse.json({
        book_id: 1,
        bookmarks: [{ id: 1, book_id: 1, page: 9, label: 'Lanjut', ...times }],
        highlights: [
          {
            id: 1,
            book_id: 1,
            page: 12,
            quote: 'Kutipan rahasia',
            color: 'green',
            is_public: false,
            note: { id: 5, body: LONG_NOTE },
            ...times,
          },
          {
            id: 2,
            book_id: 1,
            page: 3,
            quote: 'Kutipan umum',
            color: 'red',
            is_public: true,
            note: null,
            ...times,
          },
        ],
        page_notes: [
          {
            id: 6,
            book_id: 1,
            page: 10,
            body: 'Soal **ini**',
            is_public: false,
            ...times,
          },
        ],
      }),
    ),
  )
})
afterEach(() => {
  server.events.removeAllListeners()
  vi.unstubAllGlobals()
  server.resetHandlers()
})
afterAll(() => server.close())

function open(...entries: string[]) {
  const client = createQueryClient()
  client.setDefaultOptions({ queries: { retry: false } })
  client.setQueryData(currentUserQuery.queryKey, agam)
  const router = createMemoryRouter(
    [
      { path: '/admin/users', element: <h1>Daftar</h1> },
      { path: '/admin/users/:userId', element: <UserPage /> },
      {
        path: '/admin/users/:userId/shelves/:shelfId',
        element: <UserShelfPage />,
      },
      {
        path: '/admin/users/:userId/annotations/:bookId',
        element: <UserAnnotationsPage />,
      },
      { path: '/books/:id', element: <h1>Detail buku</h1> },
    ],
    { initialEntries: entries },
  )
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}
const rows = async (name: string) =>
  within(await screen.findByRole('list', { name })).getAllByRole('listitem')
const click = async (role: string, name: string | RegExp) =>
  userEvent.click(await screen.findByRole(role, { name }))

describe('reading', () => {
  it('shows who it is, and the progress and last time of every book', async () => {
    const router = open('/admin/users/2')
    await screen.findByRole('heading', { level: 1, name: 'Budi' })
    expect(screen.getByRole('banner').textContent).toMatch(/budi@example\.com.*Pembaca/)
    expect(screen.queryByText('Anda')).toBeNull()
    const [current, finished, unread] = await rows('Buku')
    expect(current!.textContent).toMatch(
      /Sedang dibaca · halaman 50 dari 200.*Terakhir dibaca 20 Des 2026.*25%/,
    )
    expect(finished!.textContent).toMatch(/Selesai · halaman 200 dari 200.*100%/)
    expect(unread!.textContent).toMatch(/Belum dibaca/)
    expect(unread!.textContent).not.toMatch(/Terakhir/)
    expect(document.title).toBe('Aktivitas pengguna · Agam Bookshelf')
    // Hanya bagian yang terbuka yang diminta, dan tidak ada yang ditulis.
    expect(requests.toSorted()).toEqual(['GET /api/users/2', 'GET /api/users/2/reading'])

    await click('link', /Tamat/)
    expect(router.state.location.pathname).toBe('/books/2')
    expect(router.state.location.state).toEqual({
      fromApp: true,
      from: '/admin/users/2',
    })
  })

  it('says when nothing was read, also on the own page', async () => {
    server.use(http.get('*/api/users/1/reading', () => list([])))
    open('/admin/users/1')
    await screen.findByText('Belum membaca buku apa pun.')
    expect(screen.getByText('Anda')).toBeTruthy()
  })

  it('loads the next page, and again after a failure, without repeating a book', async () => {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private readonly callback: (entries: object[]) => void) {}
        observe() {
          this.callback([{ isIntersecting: true }])
        }
        disconnect() {}
      },
    )
    let failed = false
    server.use(
      http.get('*/api/users/2/reading', ({ request }) => {
        if (new URL(request.url).searchParams.get('cursor') !== 'c2')
          return HttpResponse.json({
            items: [reading(1, 'Satu', 'reading', 1, 1)],
            next_cursor: 'c2',
          })
        if (!failed) {
          failed = true
          return failure(500, 'internal_error')
        }
        return list([reading(1, 'Satu', 'reading', 1, 1), reading(2, 'Dua', 'reading', 1, 1)])
      }),
    )
    open('/admin/users/2')
    await screen.findByText(/Buku berikutnya gagal dimuat/)
    await click('button', 'Coba lagi')
    await screen.findByRole('link', { name: /Dua/ })
    expect(await rows('Buku')).toHaveLength(2)
  })

  it('offers a retry when loading fails', async () => {
    server.use(
      http.get('*/api/users/2/reading', () => failure(500, 'internal_error'), {
        once: true,
      }),
    )
    open('/admin/users/2')
    await screen.findByText('Buku gagal dimuat')
    await click('button', 'Coba lagi')
    await screen.findByRole('link', { name: /Tamat/ })
  })
})

describe('sections', () => {
  it('are in the address, and the back button returns to the one before', async () => {
    const router = open('/admin/users/2')
    await click('tab', 'Rak')
    expect(router.state.location.search).toBe('?tab=shelves')
    await click('tab', 'Anotasi')
    await screen.findByRole('list', { name: 'Buku dengan anotasi' })
    await act(() => router.navigate(-1))
    await screen.findByRole('list', { name: 'Rak' })
    await act(() => router.navigate(-1))
    await screen.findByRole('list', { name: 'Buku' })
    await click('link', 'Pengguna')
    await screen.findByRole('heading', { name: 'Daftar' })
  })

  it('opens the one of a shared address, or the first', async () => {
    const router = open('/admin/users/2?tab=annotations')
    await screen.findByRole('list', { name: 'Buku dengan anotasi' })
    await act(() => router.navigate('/admin/users/2?tab=lain'))
    await screen.findByRole('list', { name: 'Buku' })
  })

  it.each([
    ['shelves', 'Belum punya rak.'],
    ['annotations', 'Belum ada anotasi.'],
  ])('%s can be empty', async (tab, text) => {
    server.use(
      http.get('*/api/users/2/shelves', () => HttpResponse.json({ items: [] })),
      http.get('*/api/users/2/annotations/books', () => HttpResponse.json({ items: [] })),
    )
    open(`/admin/users/2?tab=${tab}`)
    await screen.findByText(text)
  })

  it.each([
    ['shelves', '*/api/users/2/shelves', 'Rak'],
    ['annotations', '*/api/users/2/annotations/books', 'Buku dengan anotasi'],
  ])('%s offers a retry', async (tab, path, name) => {
    server.use(http.get(path, () => failure(500, 'internal_error'), { once: true }))
    open(`/admin/users/2?tab=${tab}`)
    await click('button', 'Coba lagi')
    await screen.findByRole('list', { name })
  })
})

describe('shelves', () => {
  it('tell what is private, and open', async () => {
    const router = open('/admin/users/2?tab=shelves')
    const [secret, shared] = await rows('Rak')
    expect(secret!.textContent).toMatch(/Rahasia1 buku ·Privat/)
    expect(shared!.textContent).toMatch(/Umum0 buku ·Publik/)
    await click('link', /Rahasia/)
    expect(router.state.location.pathname).toBe('/admin/users/2/shelves/7')
    await screen.findByRole('heading', { level: 1, name: 'Rahasia' })
    expect(screen.getByRole('banner').textContent).toMatch(/Rak Budi · 1 buku · Privat/)
    expect((await rows('Buku'))[0]!.textContent).toMatch(/Tersimpan.*Belum dibuka/)
    // Nama rak privat tidak tertinggal di riwayat browser.
    expect(document.title).not.toContain('Rahasia')
    await click('link', 'Rak pengguna')
    await waitFor(() => expect(router.state.location.search).toBe('?tab=shelves'))
  })

  it('can be empty', async () => {
    open('/admin/users/2/shelves/8')
    await screen.findByText('Belum ada buku di rak ini.')
  })

  it.each(['/admin/users/2/shelves/99', '/admin/users/2/shelves/x'])(
    '%s is missing',
    async (path) => {
      open(path)
      await screen.findByRole('heading', { name: 'Rak tidak ditemukan' })
    },
  )

  it('is missing when it was deleted after the list was loaded', async () => {
    server.use(http.get('*/api/users/2/shelves/7/books', () => failure(404, 'not_found')))
    open('/admin/users/2/shelves/7')
    await screen.findByRole('heading', { name: 'Rak tidak ditemukan' })
  })

  it('offers a retry', async () => {
    server.use(
      http.get('*/api/users/2/shelves', () => failure(500, 'internal_error'), {
        once: true,
      }),
    )
    open('/admin/users/2/shelves/7')
    await click('button', 'Coba lagi')
    await screen.findByRole('heading', { name: 'Rahasia' })
  })
})

describe('annotations', () => {
  it('are complete, in the order of the pages, with colour and visibility', async () => {
    open('/admin/users/2?tab=annotations')
    await click('link', /Sedang.*1 bookmark.*2 highlight.*2 catatan/)
    await screen.findByRole('heading', { level: 1, name: 'Sedang' })
    expect(screen.getByText('Anotasi Budi')).toBeTruthy()
    const texts = (await rows('Anotasi')).map((row) => row.textContent)
    expect(texts).toEqual([
      expect.stringMatching(/Kutipan umumHighlight merah · Halaman 3 ·Publik/),
      expect.stringMatching(/LanjutBookmark · Halaman 9 ·Privat/),
      expect.stringMatching(/Soal iniCatatan · Halaman 10 ·Privat/),
      expect.stringMatching(/Kutipan rahasiaAwal.*akhirHighlight hijau · Halaman 12 ·Privat/),
    ])
    expect(document.title).toBe('Aktivitas pengguna · Agam Bookshelf')
    // Reader tidak menampilkan anotasi orang lain, jadi tidak ada tautan ke sana.
    const links = screen.getAllByRole<HTMLAnchorElement>('link').map(({ pathname }) => pathname)
    expect(links).toEqual(['/admin/users/2', '/books/1'])
    expect(requests.every((request) => request.startsWith('GET '))).toBe(true)
  })

  it('offers a retry for what failed', async () => {
    server.use(
      http.get('*/api/users/2/books/1/annotations', () => failure(500, 'internal_error'), {
        once: true,
      }),
    )
    open('/admin/users/2/annotations/1')
    await click('button', 'Coba lagi')
    await screen.findByText('Kutipan umum')
    expect(requests.filter((request) => request === 'GET /api/books/1')).toHaveLength(1)
  })

  it('can be gone', async () => {
    server.use(
      http.get('*/api/users/2/books/1/annotations', () =>
        HttpResponse.json({
          book_id: 1,
          bookmarks: [],
          highlights: [],
          page_notes: [],
        }),
      ),
    )
    open('/admin/users/2/annotations/1')
    await screen.findByText('Belum ada anotasi di buku ini.')
  })

  it.each([5, 'x'])('says that book %s is missing', async (id) => {
    server.use(
      http.get('*/api/books/5', () => failure(404, 'not_found')),
      http.get('*/api/users/2/books/5/annotations', () => failure(404, 'not_found')),
    )
    open(`/admin/users/2/annotations/${id}`)
    await screen.findByRole('heading', { name: 'Buku tidak ditemukan' })
  })
})

it.each(['9', '0', 'budi', '9/shelves/7', 'x/shelves/7', '9/annotations/1', 'x/annotations/1'])(
  'says that user %s is missing',
  async (path) => {
    server.use(
      http.get('*/api/users/9/*', () => failure(404, 'not_found')),
      http.get('*/api/users/9/shelves/*', () => failure(404, 'not_found')),
    )
    open(`/admin/users/${path}`)
    await screen.findByRole('heading', { name: 'Pengguna tidak ditemukan' })
    await click('link', 'Lihat semua pengguna')
    await screen.findByRole('heading', { name: 'Daftar' })
  },
)

it('offers a retry when the user cannot be loaded', async () => {
  server.use(
    http.get('*/api/users/2', () => failure(500, 'internal_error'), {
      once: true,
    }),
  )
  open('/admin/users/2')
  await screen.findByText('Pengguna gagal dimuat')
  await click('button', 'Coba lagi')
  await screen.findByRole('heading', { name: 'Budi' })
})
