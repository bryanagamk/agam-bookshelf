import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { currentUserQuery, type User } from '@/features/auth/current-user'
import type { Book } from '@/features/book/book'
import type { BookDetail } from '@/features/book/queries'
import { beginBook, refresh, removeUser, writeChunk } from '@/features/offline/library'
import { savedKey } from '@/features/offline/saved'
import { server } from '@/mocks/node'
import { homeRoutes } from './routes'

const ME = 1
const progress = (percentage: number, status: 'reading' | 'finished' = 'reading') => ({
  book_id: 1,
  page: 84,
  percentage,
  status,
  client_updated_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
})
const book = (id: number, change: Partial<Book> = {}): Book => ({
  id,
  title: `Buku ${id}`,
  authors: ['Ratna Wulandari'],
  tags: [],
  series: null,
  series_index: null,
  language: 'id',
  published_year: 2020,
  page_count: 200,
  download_allowed: false,
  is_private: false,
  cover_url: null,
  progress: null,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  ...change,
})
const reading = (id: number, change: Partial<Book> = {}) =>
  book(id, { progress: progress(42), ...change })
const started = (name: string, next: Book) => ({
  name,
  book_count: 4,
  finished_count: 3,
  next_book: { ...next, series: name, series_index: 4 },
})
const series = (name: string, finished_count = 0) => ({
  name,
  book_count: 3,
  finished_count,
  first_books: [book(1), book(2), book(3)],
})

const PATHS = {
  reading: '*/api/books/continue-reading',
  started: '*/api/series/continue',
  series: '*/api/series',
  newest: '*/api/books',
}
type Part = keyof typeof PATHS
let items: Record<Part, object[]>
const serve = (part: Part) =>
  http.get(PATHS[part], ({ request }) => {
    const limit = Number(new URL(request.url).searchParams.get('limit'))
    return HttpResponse.json({ items: items[part].slice(0, limit), next_cursor: null })
  })
const fail = (part: Part) =>
  server.use(
    http.get(PATHS[part], () =>
      HttpResponse.json({ error: { code: 'internal_error', message: 'Gagal' } }, { status: 500 }),
    ),
  )
/** The answer comes when the result is called. */
function hold(part: Part) {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  server.use(
    http.get(PATHS[part], async () => {
      await held
      return HttpResponse.json({ items: items[part], next_cursor: null })
    }),
  )
  return () => act(() => release())
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  items = {
    reading: [reading(1), reading(2, { title: 'Laut Biru' })],
    started: [started('Juru Peta', book(4, { title: 'Mercu' }))],
    series: [series('Juru Peta', 1), series('Gang & Kenanga')],
    newest: Array.from({ length: 9 }, (_, index) => book(11 + index)),
  }
  server.use(serve('reading'), serve('started'), serve('series'), serve('newest'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  act(() => onlineManager.setOnline(true))
  await act(() => removeUser(ME))
  localStorage.clear()
  server.resetHandlers()
})
afterAll(() => server.close())

function open(role: User['role'] = 'reader') {
  const client = createQueryClient()
  client.setQueryData(currentUserQuery.queryKey, { id: ME, role } as User)
  const router = createMemoryRouter([
    ...homeRoutes,
    { path: '/read/:id', element: <h1>Reader</h1> },
    { path: '/books/:id', element: <h1>Detail</h1> },
  ])
  render(
    <QueryClientProvider client={client}>
      <main id="main" tabIndex={-1}>
        <RouterProvider router={router} />
      </main>
    </QueryClientProvider>,
  )
  return { router, client }
}
const part = async (name: string) => within(await screen.findByRole('region', { name }))
const names = () => screen.queryAllByRole('region').map((item) => within(item).getByRole('heading', { level: 2 }).textContent)
const all = () => waitFor(() => expect(names()).toContain('Baru ditambahkan'))
const hrefs = (scope: { getAllByRole: typeof screen.getAllByRole }) =>
  scope.getAllByRole('link').map((link) => link.getAttribute('href'))

describe('the parts', () => {
  it('each lead somewhere', async () => {
    const { router } = open()
    await all()
    expect(names()).toEqual(['Lanjutkan membaca', 'Lanjutkan seri', 'Seri buku', 'Baru ditambahkan'])

    const current = await part('Lanjutkan membaca')
    expect(current.getByRole('link', { name: 'Lanjutkan: Buku 1' }).getAttribute('href')).toBe('/read/1')
    expect(current.getByRole('link', { name: 'Buku 1' }).getAttribute('href')).toBe('/books/1')
    expect(current.getByRole('link', { name: /^Laut Biru/ }).getAttribute('href')).toBe('/read/2')
    expect(current.getByText('Halaman 84 dari 200')).toBeTruthy()

    const next = await part('Lanjutkan seri')
    expect(next.getByText('Juru Peta #4')).toBeTruthy()
    expect(next.getByText('3 dari 4 buku selesai')).toBeTruthy()
    expect(next.getByRole('link', { name: 'Mulai Mercu' }).getAttribute('href')).toBe('/read/4')

    const shelf = await part('Seri buku')
    expect(hrefs(shelf)).toEqual(['/catalog?series=Juru+Peta', '/catalog?series=Gang+%26+Kenanga'])
    expect(shelf.getByText('3 buku, 1 selesai')).toBeTruthy()
    expect(shelf.getByText('3 buku')).toBeTruthy()

    const newest = await part('Baru ditambahkan')
    expect(newest.getAllByRole('listitem')).toHaveLength(6)
    expect(newest.getByRole('link', { name: /^Lihat semua/ }).getAttribute('href')).toBe('/catalog')

    // The reader leads back to here.
    await userEvent.click(next.getByRole('link', { name: 'Mulai Mercu' }))
    await screen.findByRole('heading', { name: 'Reader' })
    expect(router.state.location.state).toMatchObject({ from: '/' })
  })

  it('are left out when there is nothing in them', async () => {
    items.started = []
    items.series = []
    open()
    await all()
    expect(names()).toEqual(['Lanjutkan membaca', 'Baru ditambahkan'])
  })

  it.each([
    [3, 3, false],
    [4, 3, true],
  ])('leads to the other books when %i are being read', async (count, shown, hasLink) => {
    items.reading = Array.from({ length: count }, (_, index) => reading(index + 1))
    open()
    const current = await part('Lanjutkan membaca')
    expect(current.getAllByRole('progressbar')).toHaveLength(shown)
    const link = current.queryByRole('link', { name: /^Lihat semua/ })
    expect(link?.getAttribute('href')).toBe(hasLink ? '/catalog?sort=last_read' : undefined)
  })

  it('keeps many series short, but none out of reach', async () => {
    items.started = Array.from({ length: 6 }, (_, index) => started(`Seri ${index}`, book(20 + index)))
    items.series = Array.from({ length: 9 }, (_, index) => series(`Seri ${index}`))
    open()
    const next = await part('Lanjutkan seri')
    expect(next.getAllByRole('listitem')).toHaveLength(4)
    await userEvent.click(next.getByRole('button', { name: 'Lihat semua seri' }))
    expect(next.getAllByRole('listitem')).toHaveLength(6)
    const shelf = await part('Seri buku')
    expect(shelf.getAllByRole('listitem')).toHaveLength(8)
    expect(shelf.getByRole('link', { name: /^Lihat semua/ }).getAttribute('href')).toBe('/catalog')
  })

  it('marks private books and books on this device', async () => {
    localStorage.setItem(savedKey(ME), '[1,2]')
    items.reading = [reading(1, { is_private: true }), reading(2, { is_private: true })]
    items.newest = [book(1, { is_private: true }), book(5)]
    open()
    await all()
    const current = await part('Lanjutkan membaca')
    expect(current.getAllByText('Privat')).toHaveLength(2)
    expect(current.getAllByText('Offline')).toHaveLength(2)
    const newest = await part('Baru ditambahkan')
    expect(newest.getAllByText('Privat')).toHaveLength(1)
    expect(newest.getAllByText('Offline')).toHaveLength(1)
  })
})

describe('somebody new', () => {
  beforeEach(() => {
    items.reading = []
    items.started = []
  })

  it('starts with the newest book that is not finished, which is not shown twice', async () => {
    items.newest = [book(1, { progress: progress(100, 'finished') }), book(2), book(3)]
    open()
    const first = await part('Mulai membaca')
    expect(first.getByRole('link', { name: 'Mulai membaca: Buku 2' }).getAttribute('href')).toBe('/read/2')
    expect(first.getByText('200 halaman')).toBeTruthy()
    const newest = await part('Baru ditambahkan')
    expect(newest.queryByText('Buku 2')).toBeNull()
    expect(newest.getAllByRole('listitem')).toHaveLength(2)
  })

  it('is not somebody who can go on with a series', async () => {
    items.started = [started('Juru Peta', book(4))]
    open()
    await all()
    expect(names()[0]).toBe('Lanjutkan seri')
  })

  it.each([
    ['reader', false],
    ['contributor', true],
  ] as const)('in a library without books: %s', async (role, mayUpload) => {
    items.series = []
    items.newest = []
    open(role)
    await screen.findByRole('heading', { name: 'Perpustakaan masih kosong' })
    expect(Boolean(screen.queryByRole('link', { name: 'Unggah buku' }))).toBe(mayUpload)
  })
})

describe('loading', () => {
  it('shows nothing below a part that is still coming, so that nothing moves', async () => {
    const release = hold('started')
    open()
    await part('Lanjutkan membaca')
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)))
    expect(names()).toEqual(['Lanjutkan membaca'])
    expect(screen.getByRole('status').textContent).toBe('Memuat beranda…')
    await release()
    await all()
    expect(screen.getByRole('status').textContent).toBe('')
  })

  it('does not let a very slow part hold up the others', async () => {
    const release = hold('reading')
    open()
    await waitFor(() => expect(names()).toEqual(['Lanjutkan seri', 'Seri buku', 'Baru ditambahkan']), {
      timeout: 4500,
    })
    await release()
    await waitFor(() => expect(names()[0]).toBe('Lanjutkan membaca'))
  })
})

describe('a part that fails', () => {
  it.each<[Part, string]>([
    ['reading', 'Lanjutkan membaca'],
    ['started', 'Lanjutkan seri'],
    ['series', 'Seri buku'],
    ['newest', 'Baru ditambahkan'],
  ])('leaves the others, and can be tried again: %s', async (name, title) => {
    fail(name)
    open()
    await waitFor(() => expect(names()).toHaveLength(4))
    const region = screen.getByRole('region', { name: title })
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    const release = hold(name)
    await userEvent.click(within(region).getByRole('button', { name: 'Coba lagi' }))
    // It stays until the answer is there.
    expect(within(region).getByRole('alert')).toBeTruthy()
    expect(names()).toHaveLength(4)
    await release()
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(within(region).getAllByRole('link').length).toBeGreaterThan(0)
    expect(document.activeElement).toBe(region)
  })

  it('keeps the focus on the page when there turns out to be nothing in it', async () => {
    fail('series')
    open()
    await waitFor(() => expect(names()).toHaveLength(4))
    items.series = []
    server.use(serve('series'))
    await userEvent.click(screen.getByRole('button', { name: 'Coba lagi' }))
    await waitFor(() => expect(names()).toHaveLength(3))
    expect(document.activeElement).toBe(screen.getByRole('main'))
  })

  it('is said once when nothing came at all', async () => {
    for (const name of Object.keys(PATHS) as Part[]) fail(name)
    open()
    await screen.findByRole('heading', { name: 'Beranda gagal dimuat' })
    server.use(serve('reading'), serve('started'), serve('series'), serve('newest'))
    await userEvent.click(screen.getByRole('button', { name: 'Coba lagi' }))
    await all()
    expect(names()).toHaveLength(4)
  })
})

it('asks again after reading', async () => {
  const { router } = open()
  await all()
  await userEvent.click(screen.getByRole('link', { name: 'Lanjutkan: Buku 1' }))
  await screen.findByRole('heading', { name: 'Reader' })
  items.reading = [reading(2)]
  items.started = [started('Gang Kenanga', book(7, { title: 'Rumah' }))]
  await act(() => router.navigate(-1))
  await screen.findByRole('link', { name: 'Lanjutkan: Buku 2' })
  await screen.findByRole('link', { name: 'Mulai Rumah' })
})

describe('without internet', () => {
  async function save(id: number, title: string, readAt: string | null) {
    const detail = {
      ...book(id, { title }),
      file_size_bytes: 4,
      file_sha256: 'a'.repeat(64),
      progress: readAt && { ...progress(42), book_id: id, client_updated_at: readAt },
    } as unknown as BookDetail
    await writeChunk(await beginBook(ME, detail), new ArrayBuffer(4))
    await refresh(ME)
  }
  function goOffline() {
    server.use(http.get('*/api/*', () => HttpResponse.error()))
    onlineManager.setOnline(false)
  }

  it('has the books on this device, also when the connection breaks in between', async () => {
    await save(1, 'Peta Rempah', '2026-12-01T00:00:00Z')
    await save(2, 'Laut Biru', '2026-12-05T00:00:00Z')
    await save(3, 'Kota Lama', null)
    open()
    await all()
    act(goOffline)
    const kept = await part('Buku offline')
    expect(names()).toEqual(['Lanjutkan membaca', 'Buku offline'])
    expect(screen.getByRole('link', { name: 'Lanjutkan: Laut Biru' }).getAttribute('href')).toBe('/read/2')
    expect(kept.getAllByRole('listitem').map((item) => within(item).getByRole('link').getAttribute('href'))).toEqual(
      ['/books/2', '/books/1', '/books/3'],
    )
    expect(kept.queryByRole('button')).toBeNull()

    server.use(serve('reading'), serve('started'), serve('series'), serve('newest'))
    act(() => onlineManager.setOnline(true))
    await all()
  })

  it('says how to get books when there are none', async () => {
    goOffline()
    open()
    await screen.findByText('Belum ada buku offline')
    expect(names()).toEqual([])
  })
})
