import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { currentUserQuery, type User } from '@/features/auth/current-user'
import { profileRoutes } from '@/features/auth/routes'
import { bookRoutes } from '@/features/book/routes'
import type { BookDetail } from '@/features/book/queries'
import { catalogRoutes } from '@/features/catalog/routes'
import { homeRoutes } from '@/features/home/routes'
import { shelvesRoutes } from '@/features/shelves/routes'
import { SidebarProvider } from '@/components/ui/sidebar'
import { SidebarShelves } from '@/features/shelves/SidebarShelves'
import { server } from '@/mocks/node'
import { beginBook, refresh, removeUser, writeChunk } from './library'
import { savedIds, savedKey } from './saved'
import { forgetBook } from './saver'
import { startSync } from './sync'

const ME = 1
const detail = (id: number, title: string, readAt: string | null = null, size = 4) =>
  ({
    id,
    title,
    authors: ['Ratna Wulandari'],
    tags: [],
    series: null,
    series_index: null,
    language: 'id',
    published_year: 2020,
    page_count: 200,
    download_allowed: false,
    cover_url: null,
    description: '',
    file_size_bytes: size,
    file_sha256: 'a'.repeat(64),
    my_shelf_ids: [],
    my_annotation_counts: { bookmarks: 0, highlights: 0, notes: 0 },
    progress: readAt && {
      ...{ book_id: id, page: 20, percentage: 10, status: 'reading' },
      ...{ client_updated_at: readAt, updated_at: readAt },
    },
  }) as unknown as BookDetail

const PETA = detail(1, 'Peta Rempah', '2026-12-01T00:00:00Z')
const LAUT = detail(2, 'Laut Biru', '2026-12-05T00:00:00Z')
const KOTA = detail(3, 'Kota Lama', '2026-12-03T00:00:00Z')

/** As the saver does it. */
async function save(book: BookDetail) {
  await writeChunk(await beginBook(ME, book), new ArrayBuffer(book.file_size_bytes))
  await refresh(ME)
}
let shelves: object[]
/** An answer of the server would tell the app that it is online. */
function goOffline() {
  server.use(http.get('*/api/*', () => HttpResponse.error()))
  onlineManager.setOnline(false)
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  shelves = []
  server.use(
    http.get('*/api/shelves', () => HttpResponse.json({ items: shelves })),
    http.get('*/api/books', () =>
      HttpResponse.json({ items: [PETA, LAUT, KOTA], next_cursor: null }),
    ),
    http.get('*/api/books/continue-reading', () =>
      HttpResponse.json({ items: [LAUT, KOTA, PETA] }),
    ),
    http.get('*/api/books/:id', ({ params }) =>
      HttpResponse.json([PETA, LAUT, KOTA].find(({ id }) => id === Number(params.id))),
    ),
  )
})
afterEach(async () => {
  vi.restoreAllMocks()
  act(() => onlineManager.setOnline(true))
  await act(() => removeUser(ME))
  localStorage.clear()
  server.resetHandlers()
})
afterAll(() => server.close())

function open(path: string, extra?: React.ReactNode) {
  const client = createQueryClient()
  client.setDefaultOptions({ queries: { retry: false } })
  client.setQueryData(currentUserQuery.queryKey, { id: ME, display_name: 'Agam', role: 'reader' } as User)
  const children = [...homeRoutes, ...catalogRoutes, ...bookRoutes, ...shelvesRoutes, ...profileRoutes]
  const router = createMemoryRouter(
    [{ path: '/', children: extra ? [{ path: '*', element: extra }] : children }],
    { initialEntries: [path] },
  )
  render(
    <QueryClientProvider client={client}>
      <main id="main" tabIndex={-1}>
        <RouterProvider router={router} />
      </main>
    </QueryClientProvider>,
  )
  return router
}
const heading = (name: string, level = 1) => screen.findByRole('heading', { level, name })
const device = () => screen.queryByRole('region', { name: 'Di perangkat ini' })
const titles = () =>
  within(screen.getByRole('list', { name: 'Buku' }))
    .getAllByRole('listitem')
    .map((item) => within(item).getByRole('link').textContent)
const marked = (scope: HTMLElement) =>
  within(scope)
    .getAllByRole('link')
    .filter((link) => /Tersimpan Offline/.test(link.textContent))
    .map((link) => [PETA, LAUT, KOTA].find(({ title }) => link.textContent.includes(title))?.title)

describe('the mark of a book on this device', () => {
  it.each(['grid', 'list'])('is written in the catalog (%s), and follows at once', async (view) => {
    localStorage.setItem('agam.catalog-view', view)
    open('/catalog')
    const list = await screen.findByRole('list', { name: 'Buku' })
    expect(marked(list)).toEqual([])
    await act(() => save(PETA))
    expect(marked(list)).toEqual(['Peta Rempah'])
    // In another tab.
    act(() => {
      localStorage.setItem(savedKey(ME), '[1,3]')
      window.dispatchEvent(new StorageEvent('storage'))
    })
    expect(marked(list)).toEqual(['Peta Rempah', 'Kota Lama'])
    await act(() => forgetBook(ME, PETA.id))
    expect(marked(list)).toEqual([])
  })

  it('is written on the large and on the small books of "Lanjutkan membaca"', async () => {
    localStorage.setItem(savedKey(ME), '[2,1]')
    open('/')
    const section = await screen.findByRole('region', { name: 'Lanjutkan membaca' })
    expect(marked(section)).toEqual(['Peta Rempah'])
    expect(within(section).getAllByText('Offline')).toHaveLength(2)
    expect(within(section).getByRole('heading', { name: 'Laut Biru' })).toBeTruthy()
  })
})

describe('the shelf in the list of shelves', () => {
  it('comes with the first book and goes with the last, above the invitation to make one', async () => {
    open('/shelves')
    await screen.findByText('Belum ada rak')
    expect(device()).toBeNull()
    await act(() => save(PETA))
    await act(() => save(LAUT))
    const link = within(device()!).getByRole('link', { name: /^Offline/ })
    expect(link.textContent).toContain('2 buku · Bisa dibaca tanpa internet')
    expect(link.getAttribute('href')).toBe('/shelves/offline')
    const invitation = screen.getByText('Belum ada rak')
    expect(link.compareDocumentPosition(invitation)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    await act(() => forgetBook(ME, PETA.id))
    await act(() => forgetBook(ME, LAUT.id))
    expect(device()).toBeNull()
  })

  it('is not mixed up with a shelf of the same name', async () => {
    await save(PETA)
    const owner = { id: ME, display_name: 'Agam' }
    shelves = [{ id: 7, name: 'Offline', is_owner: true, is_public: false, owner, book_count: 5 }]
    open('/shelves')
    const own = await screen.findByRole('region', { name: 'Rak saya' })
    expect(within(own).getByRole('link').getAttribute('href')).toBe('/shelves/7')
    expect(within(device()!).getByRole('link').getAttribute('href')).toBe('/shelves/offline')
  })

  it('stays when the server fails', async () => {
    await save(PETA)
    server.use(http.get('*/api/shelves', () => new HttpResponse(null, { status: 500 })))
    open('/shelves')
    await screen.findByRole('button', { name: 'Coba lagi' })
    expect(device()).not.toBeNull()
  })

  it('is what is left without internet', async () => {
    await save(PETA)
    goOffline()
    open('/shelves')
    await screen.findByText(/^Rak lain butuh internet/)
    expect(device()).not.toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('says how to get books when there is no internet and nothing on the device', async () => {
    goOffline()
    open('/shelves')
    await screen.findByText('Butuh internet')
    expect(screen.getByText(/ketuk “Simpan untuk offline”/)).toBeTruthy()
    expect(device()).toBeNull()
  })

  it('is in the sidebar too', async () => {
    localStorage.setItem(savedKey(ME), '[1]')
    open(
      '/shelves/offline',
      <SidebarProvider open onOpenChange={() => {}}>
        <SidebarShelves />
      </SidebarProvider>,
    )
    const link = await screen.findByRole('link', { name: 'Offline' })
    expect(link.getAttribute('href')).toBe('/shelves/offline')
    expect(link.getAttribute('aria-current')).toBe('page')
  })
})

describe('the shelf itself', () => {
  it('has all books on the device, the last read first, and nothing to change it', async () => {
    for (const book of [PETA, LAUT, KOTA]) await save(book)
    open('/shelves/offline')
    await heading('Offline')
    await screen.findByText(/^3 buku · Tersimpan di perangkat ini/)
    const order = titles()
    expect(order[0]).toContain('Laut Biru')
    expect(order[1]).toContain('Kota Lama')
    expect(order[2]).toContain('Peta Rempah')
    expect(screen.queryByRole('button', { name: /Publik|Ubah|Hapus|Ganti/ })).toBeNull()
    expect(screen.getByRole('link', { name: /^Kelola/ }).getAttribute('href')).toBe(
      '/profile#buku-offline',
    )
  })

  it.each(['grid', 'list'])('says of a private book both that it is private and here (%s)', async (view) => {
    localStorage.setItem('agam.catalog-view', view)
    await save({ ...PETA, is_private: true })
    await save(LAUT)
    open('/shelves/offline')
    const link = await screen.findByRole('link', { name: /Peta Rempah/ })
    within(link).getByText('Privat')
    within(link).getByText('Offline')
    // Not on the cover, where the other mark is.
    expect(within(link).getByText('Privat').closest('.group\\/cover')).toBeNull()
    expect(within(screen.getByRole('link', { name: /Laut Biru/ })).queryByText('Privat')).toBeNull()
  })

  it('loses a book that its uploader made private', async () => {
    await save(PETA)
    await save(LAUT)
    open('/shelves/offline')
    await screen.findByText(/^2 buku ·/)
    server.use(
      http.get('*/api/books/:id/annotations', () =>
        HttpResponse.json({ bookmarks: [], highlights: [], notes: [] }),
      ),
      http.get('*/api/books/:id', ({ params }) =>
        params.id === '1'
          ? HttpResponse.json({ error: { code: 'not_found', message: 'x' } }, { status: 404 })
          : HttpResponse.json(LAUT),
      ),
    )
    const client = createQueryClient()
    client.setQueryData(currentUserQuery.queryKey, { id: ME, display_name: 'Agam', role: 'reader' } as User)
    const stop = startSync(client)
    try {
      await screen.findByText(/^1 buku ·/)
      expect(screen.queryByText('Peta Rempah')).toBeNull()
      expect(screen.getByRole('link', { name: /Laut Biru/ })).toBeTruthy()
    } finally {
      stop()
    }
  })

  it('leads into a book and back again', async () => {
    await save(PETA)
    const router = open('/shelves')
    await userEvent.click(await screen.findByRole('link', { name: /^Offline/ }))
    await userEvent.click(await screen.findByRole('link', { name: /Peta Rempah/ }))
    await heading('Peta Rempah')
    await userEvent.click(screen.getByRole('link', { name: 'Rak Offline' }))
    await heading('Offline')
    await userEvent.click(screen.getByRole('link', { name: 'Rak' }))
    await heading('Rak')
    expect(router.state.location.pathname).toBe('/shelves')
  })

  it('shows what is still being saved, but not without internet', async () => {
    await save(PETA)
    // Two chunks, of which one is here.
    const size = 1024 * 1024 * 2
    await writeChunk(await beginBook(ME, detail(2, 'Laut Biru', null, size)), new ArrayBuffer(size / 2))
    await refresh(ME)
    open('/shelves/offline')
    expect((await screen.findByRole('link', { name: /Laut Biru/ })).textContent).toContain('Menyimpan 50%')
    screen.getByText(/^1 buku ·/)
    act(goOffline)
    expect(screen.queryByText('Laut Biru')).toBeNull()
    expect(screen.getByRole('link', { name: /Peta Rempah/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /ke rak$/ })).toBeNull()
  })

  it('is no dead end when the last book is removed', async () => {
    await save(PETA)
    open('/shelves/offline')
    await screen.findByRole('list', { name: 'Buku' })
    await act(() => forgetBook(ME, PETA.id))
    await waitFor(() => expect(screen.getByText('Belum ada buku offline')).toBeTruthy())
    expect(screen.getByRole('link', { name: 'Buka katalog' }).getAttribute('href')).toBe('/catalog')
    expect(screen.getByRole('link', { name: 'Rak' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: /^Kelola/ })).toBeNull()
  })
})

describe('storage that cannot be read for a while', () => {
  /** On the device since an earlier visit, so nothing of it has been read yet. */
  async function savedBefore() {
    await writeChunk(await beginBook(ME, PETA), new ArrayBuffer(4))
    localStorage.setItem(savedKey(ME), '[1]')
  }
  const broken = () =>
    vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(() => {
      throw new Error('broken')
    })
  const message = () => screen.findByText(/^Buku offline tidak bisa dibaca/)
  const retry = async () => userEvent.click(screen.getByRole('button', { name: 'Coba lagi' }))

  it('is not called empty by the shelf, and can be tried again', async () => {
    await savedBefore()
    const failure = broken()
    open('/shelves/offline')
    await message()
    await retry()
    await message()
    expect(screen.queryByText('Belum ada buku offline')).toBeNull()
    expect([...savedIds(ME)]).toEqual([1])
    failure.mockRestore()
    await retry()
    await screen.findByRole('link', { name: /Peta Rempah/ })
    expect([...savedIds(ME)]).toEqual([1])
  })

  it('also when it never answers', async () => {
    await savedBefore()
    broken()
    vi.spyOn(indexedDB, 'open').mockReturnValue({} as IDBOpenDBRequest)
    open('/shelves/offline')
    await message()
    expect([...savedIds(ME)]).toEqual([1])
  })

  it('also when it opens but never gives the books, until it does again', async () => {
    await savedBefore()
    const stuck = { objectStore: () => ({ getAll: () => ({}) }) } as unknown as IDBTransaction
    const failure = vi.spyOn(IDBDatabase.prototype, 'transaction').mockReturnValue(stuck)
    open('/shelves/offline')
    await message()
    expect([...savedIds(ME)]).toEqual([1])
    failure.mockRestore()
    await retry()
    await screen.findByRole('link', { name: /Peta Rempah/ })
  })

  it.each([
    ['the catalog', '/catalog', 'Peta Rempah'],
    ['Beranda', '/', 'Peta Rempah'],
    ['a book', '/books/1', 'Peta Rempah'],
  ])('is said by %s without internet', async (_, path, title) => {
    await savedBefore()
    goOffline()
    const failure = broken()
    open(path)
    await message()
    expect(screen.queryByText('Belum ada buku offline')).toBeNull()
    failure.mockRestore()
    await retry()
    await waitFor(() => expect(screen.getAllByText(title).length).toBeGreaterThan(0))
    expect([...savedIds(ME)]).toEqual([1])
  })

  it('is said by the page of a book and by the profile with internet', async () => {
    await savedBefore()
    const failure = broken()
    const router = open('/books/1')
    await heading('Peta Rempah')
    await message()
    expect(screen.queryByRole('button', { name: /^Simpan untuk offline/ })).toBeNull()
    await act(() => router.navigate('/profile'))
    await message()
    failure.mockRestore()
    await retry()
    await screen.findByRole('button', { name: 'Hapus “Peta Rempah” dari perangkat' })
  })

  it('does not promise reading in the list of shelves, but keeps the shelf', async () => {
    await savedBefore()
    broken()
    open('/shelves')
    await screen.findByText('1 buku · Sedang tidak bisa dibaca')
    expect(screen.queryByText(/Bisa dibaca tanpa internet/)).toBeNull()
  })

  it('does not take away books that are on the screen', async () => {
    await save(PETA)
    open('/shelves/offline')
    await screen.findByRole('link', { name: /Peta Rempah/ })
    broken()
    await act(() => refresh(ME).catch(() => {}))
    expect(screen.getByRole('link', { name: /Peta Rempah/ })).toBeTruthy()
  })

  it('is something else than storage that the browser has emptied', async () => {
    localStorage.setItem(savedKey(ME), '[1]')
    open('/shelves')
    await waitFor(() => expect(savedIds(ME).size).toBe(0))
    expect(device()).toBeNull()
  })
})
