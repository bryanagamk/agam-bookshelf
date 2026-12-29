import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { Toaster } from '@/components/Toaster'
import { toast } from '@/components/toast'
import { server } from '@/mocks/node'
import { Component as BooksPage } from './BooksPage'
import type { Book } from './books/queries'

const make = (id: number, title: string, download_allowed = false): Book => ({
  id,
  title,
  authors: ['Penulis'],
  tags: [],
  series: null,
  series_index: null,
  language: 'id',
  published_year: null,
  page_count: 100,
  download_allowed,
  is_private: false,
  cover_url: null,
  progress: null,
  created_at: '2026-12-02T09:15:00Z',
  updated_at: '2026-12-02T09:15:00Z',
})

const PAGE = 2
let books: Book[]
let sent: [string, unknown][]
let queries: URLSearchParams[]

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  // Halaman berikutnya hanya dimuat bila diminta; di jsdom tidak ada yang bisa digulir.
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  books = [make(1, 'Atlas'), make(2, 'Botani', true), make(3, 'Cerpen')]
  sent = []
  queries = []
  type Selection = { ids: number[]; download_allowed?: boolean }
  server.use(
    http.get('*/api/books', ({ request }) => {
      const query = new URL(request.url).searchParams
      queries.push(query)
      const allowed = query.get('download_allowed')
      const found = books.filter(
        (book) =>
          (allowed === null || String(book.download_allowed) === allowed) &&
          book.title.toLowerCase().includes(query.get('q')?.toLowerCase() ?? ''),
      )
      const start = Number(query.get('cursor') ?? 0)
      const end = start + PAGE
      return HttpResponse.json({
        items: found.slice(start, end),
        next_cursor: end < found.length ? String(end) : null,
      })
    }),
    http.patch('*/api/books', async ({ request }) => {
      const body = (await request.json()) as Selection
      sent.push(['patch', body])
      books = books.map((book) =>
        body.ids.includes(book.id) ? { ...book, download_allowed: body.download_allowed! } : book,
      )
      return HttpResponse.json({ changed_count: body.ids.length })
    }),
    http.post('*/api/books/delete-impact', async ({ request }) => {
      const { ids } = (await request.json()) as Selection
      return HttpResponse.json({
        book_count: ids.length,
        annotation_count: 7,
        review_count: 3,
        affected_user_count: 2,
        shelf_count: 1,
      })
    }),
    http.post('*/api/books/delete', async ({ request }) => {
      const body = (await request.json()) as Selection
      sent.push(['delete', body])
      books = books.filter(({ id }) => !body.ids.includes(id))
      return HttpResponse.json({ changed_count: body.ids.length })
    }),
  )
})
afterEach(() => {
  toast.dismiss()
  vi.unstubAllGlobals()
  server.resetHandlers()
})
afterAll(() => server.close())

function open(path = '/admin/books') {
  const client = createQueryClient()
  client.setDefaultOptions({ queries: { retry: false } })
  const router = createMemoryRouter([{ path: '/admin/books', element: <BooksPage /> }], {
    initialEntries: [path],
  })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
      <Toaster />
    </QueryClientProvider>,
  )
  return router
}
const click = async (role: string, name: string | RegExp) =>
  userEvent.click(await screen.findByRole(role, { name }))
const isOn = async (title: string) =>
  (await screen.findByRole('switch', { name: `Izinkan unduhan ${title}` })).getAttribute(
    'aria-checked',
  ) === 'true'

it('changes the permission of one book in its row', async () => {
  open()
  expect(await isOn('Atlas')).toBe(false)
  expect(await isOn('Botani')).toBe(true)
  await click('switch', 'Izinkan unduhan Atlas')
  await screen.findAllByText('Unduhan diizinkan')
  expect(sent).toEqual([['patch', { ids: [1], download_allowed: true }]])
  expect(await isOn('Atlas')).toBe(true)
})

it('goes back to the stored permission when saving fails', async () => {
  server.use(http.patch('*/api/books', () => HttpResponse.error()))
  open()
  await click('switch', 'Izinkan unduhan Atlas')
  expect((await screen.findAllByText(/Izin unduhan belum tersimpan/)).length).toBeTruthy()
  expect(await isOn('Atlas')).toBe(false)
})

it('selects also the books that are not loaded yet, and allows them all', async () => {
  open()
  await click('checkbox', 'Pilih semua buku di tabel')
  await screen.findByText('2 dipilih')
  await click('button', /^Pilih semua, juga/)
  await screen.findByText('3 dipilih')
  await click('button', 'Izinkan unduhan')
  await screen.findAllByText('Unduhan 3 buku diizinkan')
  expect(sent).toEqual([['patch', { ids: [1, 2, 3], download_allowed: true }]])
  await waitFor(() => expect(screen.queryByText('3 dipilih')).toBeNull())
})

it('deletes the selected books only after the impact and the typed number', async () => {
  open()
  await click('checkbox', 'Pilih Atlas')
  await click('checkbox', 'Pilih Botani')
  await click('button', 'Hapus…')
  const dialog = within(await screen.findByRole('alertdialog', { name: 'Hapus 2 buku?' }))
  await dialog.findByText(/7 bookmark, highlight, dan catatan; 3 ulasan;.*2 orang.*1 rak/)
  const confirm = dialog.getByRole<HTMLButtonElement>('button', { name: 'Hapus 2 buku' })
  const field = dialog.getByRole('textbox')
  await userEvent.type(field, 'hapus 3')
  expect(confirm.disabled).toBe(true)
  await userEvent.clear(field)
  await userEvent.type(field, 'Hapus 2')
  await userEvent.click(confirm)
  await screen.findAllByText('2 buku dihapus')
  expect(sent).toEqual([['delete', { ids: [1, 2] }]])
  await screen.findByRole('link', { name: 'Cerpen' })
  expect(screen.queryByRole('link', { name: 'Atlas' })).toBeNull()
})

it('does not ask to delete the next selection when the first was cancelled while loading', async () => {
  open()
  await click('checkbox', 'Pilih Atlas')
  // Dalam satu tugas: dialognya belum sempat tampil dan menutupi halaman.
  act(() => {
    screen.getByRole('button', { name: 'Hapus…' }).click()
  })
  act(() => {
    screen.getByRole('button', { name: 'Batal pilih', hidden: true }).click()
  })
  await waitFor(() => expect(screen.queryByText('1 dipilih')).toBeNull())
  await click('checkbox', 'Pilih Botani')
  await screen.findByText('1 dipilih')
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

it('keeps the selection when deleting fails', async () => {
  server.use(
    http.post('*/api/books/delete', () =>
      HttpResponse.json({ error: { code: 'internal_error', message: 'Gagal' } }, { status: 500 }),
    ),
  )
  open()
  await click('checkbox', 'Pilih Atlas')
  await click('button', 'Hapus…')
  const dialog = within(await screen.findByRole('alertdialog'))
  await dialog.findByText(/Ikut hilang/)
  await userEvent.type(dialog.getByRole('textbox'), 'hapus 1')
  await userEvent.click(dialog.getByRole('button', { name: 'Hapus 1 buku' }))
  await dialog.findByText('Gagal')
  await userEvent.click(dialog.getByRole('button', { name: 'Batal' }))
  await screen.findByText('1 dipilih')
})

it('filters and sorts through the URL, and never keeps books selected that left the table', async () => {
  const router = open('/admin/books?download=no')
  await click('checkbox', 'Pilih Atlas')
  expect(screen.queryByRole('link', { name: 'Botani' })).toBeNull()
  await click('radio', 'Bisa diunduh')
  await screen.findByRole('link', { name: 'Botani' })
  expect(screen.queryByText(/dipilih$/)).toBeNull()
  await click('button', 'Judul')
  await waitFor(() => expect(queries.at(-1)!.get('sort')).toBe('title'))
  expect(router.state.location.search).toBe('?download=yes&sort=title')
  expect(screen.getByRole('columnheader', { name: 'Judul' }).getAttribute('aria-sort')).toBe(
    'ascending',
  )
  await click('radio', 'Semua')
  await screen.findByRole('link', { name: 'Atlas' })
  expect(screen.queryByText(/dipilih$/)).toBeNull()
})
