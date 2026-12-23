import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { Toaster } from '@/components/Toaster'
import { toast } from '@/components/toast'
import { currentUserQuery, type User } from '@/features/auth/current-user'
import { fromApp } from '@/lib/came-from-app'
import { mockOperations } from '@/mocks/handlers.generated'
import { server } from '@/mocks/node'
import { Component as BookDetailPage } from './BookDetailPage'
import type { BookDetail } from './queries'

const example = mockOperations.find((op) => op.operationId === 'getBook')!.responses[0]!.examples
const base = Object.values(example)[0] as unknown as BookDetail

type Progress = NonNullable<BookDetail['progress']>
const progress = (change: Partial<Progress> = {}): Progress => ({
  book_id: 1,
  page: 120,
  percentage: 28,
  status: 'reading',
  client_updated_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  ...change,
})
const failure = (status: number, code: string) =>
  HttpResponse.json({ error: { code, message: `Pesan ${code}` } }, { status })

let book: BookDetail
let writes: Record<string, unknown>[] = []

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  book = { ...base, id: 1, title: 'Peta Rempah', progress: null }
  writes = []
  server.use(
    http.get('*/api/books/:id', () => HttpResponse.json(book)),
    http.put('*/api/books/:id/progress', async ({ request }) => {
      const change = (await request.json()) as Partial<Progress>
      writes.push(change)
      const stored = book.progress?.client_updated_at ?? ''
      const applied = Date.parse(change.client_updated_at!) > (Date.parse(stored) || 0)
      if (applied) book = { ...book, progress: { ...progress(), ...book.progress, ...change } }
      return HttpResponse.json({ ...book.progress, applied })
    }),
  )
})
afterEach(() => {
  toast.dismiss()
  vi.restoreAllMocks()
  server.resetHandlers()
})
afterAll(() => server.close())

function open(path = '/books/1', role: User['role'] = 'reader') {
  const client = createQueryClient()
  client.setDefaultOptions({ queries: { retry: false } })
  client.setQueryData(currentUserQuery.queryKey, { id: 2, role } as User)
  const router = createMemoryRouter(
    [
      { path: '/', element: <h1>Katalog</h1> },
      { path: '/books/:bookId', element: <BookDetailPage /> },
      { path: '/read/:bookId', element: <h1>Reader</h1> },
    ],
    { initialEntries: ['/?q=peta', { pathname: path, state: fromApp }], initialIndex: 1 },
  )
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
      <Toaster />
    </QueryClientProvider>,
  )
  return { router, client }
}
const title = () => screen.findByRole('heading', { level: 1, name: book.title })
const says = async (text: RegExp) => expect((await screen.findAllByText(text)).length).toBeTruthy()

async function choose(status: string) {
  await userEvent.click(await screen.findByRole('button', { name: /^Status baca/ }))
  await userEvent.click(await screen.findByRole('menuitemradio', { name: status }))
}

describe('reading', () => {
  it('starts a new book without writing progress', async () => {
    const { router } = open()
    await userEvent.click(await screen.findByRole('link', { name: 'Mulai membaca' }))
    expect(router.state.location.pathname).toBe('/read/1')
    expect(writes).toEqual([])
  })

  it('continues at the stored page', async () => {
    book.progress = progress()
    open()
    const link = await screen.findByRole('link', { name: 'Lanjutkan · hlm. 120' })
    expect(link.getAttribute('href')).toBe('/read/1')
    expect(screen.getByText('28%')).toBeTruthy()
  })

  it('stores page 1 before reading a finished book again', async () => {
    book = { ...book, page_count: 400, progress: progress({ status: 'finished', page: 400 }) }
    const { router } = open()
    await userEvent.click(await screen.findByRole('button', { name: 'Baca lagi' }))
    await screen.findByRole('heading', { name: 'Reader' })
    expect(writes).toMatchObject([{ status: 'reading', page: 1, percentage: 0.25 }])
    expect(router.state.location.pathname).toBe('/read/1')
  })

  it('stays on the page when that cannot be stored', async () => {
    book.progress = progress({ status: 'finished' })
    server.use(http.put('*/api/books/:id/progress', () => HttpResponse.error()))
    const { router } = open()
    await userEvent.click(await screen.findByRole('button', { name: 'Baca lagi' }))
    await says(/Progres belum tersimpan\. Tidak dapat terhubung/)
    expect(router.state.location.pathname).toBe('/books/1')
  })

  it('does not send a page for a book without a page count', async () => {
    book = { ...book, page_count: 0, progress: progress({ status: 'finished', page: 1 }) }
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Baca lagi' }))
    await screen.findByRole('heading', { name: 'Reader' })
    expect(writes[0]).not.toHaveProperty('page')
  })
})

describe('status', () => {
  it('changes only the status, with a newer time, and refreshes the lists', async () => {
    const future = new Date(Date.now() + 60_000)
    future.setMilliseconds(0)
    book.progress = progress({ client_updated_at: future.toISOString() })
    const { client } = open()
    client.setQueryData(['books', 'list', {}], 'lama')
    await choose('Selesai')
    await screen.findByRole('button', { name: 'Baca lagi' })
    expect(writes).toEqual([
      { status: 'finished', client_updated_at: new Date(+future + 1000).toISOString() },
    ])
    await waitFor(() =>
      expect(client.getQueryState(['books', 'list', {}])?.isInvalidated).toBe(true),
    )
  })

  it('wins over a newer position from another device, and shows that position', async () => {
    book.progress = progress()
    open()
    await title()
    const elsewhere = new Date(Date.now() + 30_000).toISOString()
    book = { ...book, progress: progress({ page: 200, client_updated_at: elsewhere }) }
    await choose('Belum dibaca')
    await waitFor(() => expect(writes).toHaveLength(2))
    await screen.findByRole('button', { name: 'Mulai membaca' })
    expect(book.progress).toMatchObject({ status: 'unread', page: 200 })
  })

  it('goes back to the old status when the network fails', async () => {
    book.progress = progress()
    server.use(http.put('*/api/books/:id/progress', () => HttpResponse.error()))
    open()
    await choose('Selesai')
    await says(/Progres belum tersimpan/)
    expect(screen.getByRole('button', { name: 'Status baca: Sedang dibaca' })).toBeTruthy()
  })

  it('leaves an expired session to the login redirect', async () => {
    const toastError = vi.spyOn(toast, 'error')
    server.use(http.put('*/api/books/:id/progress', () => failure(401, 'unauthorized')))
    open()
    await choose('Selesai')
    await screen.findByRole('button', { name: 'Status baca: Belum dibaca' })
    expect(toastError).not.toHaveBeenCalled()
  })

  it('says so when the book was deleted meanwhile', async () => {
    open()
    await title()
    server.use(
      http.put('*/api/books/:id/progress', () => failure(404, 'not_found')),
      http.get('*/api/books/:id', () => failure(404, 'not_found')),
    )
    await choose('Selesai')
    await screen.findByRole('heading', { name: 'Buku tidak ditemukan' })
  })
})

describe('download', () => {
  it('is offered to every member, after checking that the book is still there', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    open()
    await userEvent.click(await screen.findByRole('link', { name: 'Unduh PDF' }))
    await waitFor(() => expect(click).toHaveBeenCalledOnce())
    expect((click.mock.contexts[0] as HTMLAnchorElement).getAttribute('href')).toBe(
      '/api/books/1/file?disposition=attachment',
    )
  })

  it('explains a failure instead of saving an error as a file', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    open()
    await title()
    server.use(http.get('*/api/books/:id', () => HttpResponse.error()))
    await userEvent.click(screen.getByRole('link', { name: 'Unduh PDF' }))
    await says(/PDF belum terunduh/)
    expect(click).not.toHaveBeenCalled()
    await title()
  })
})

describe('admin', () => {
  const impact = (annotation_count: number) =>
    http.get('*/api/books/:id/delete-impact', () =>
      HttpResponse.json({
        book_id: 1,
        annotation_count,
        bookmark_count: 0,
        highlight_count: annotation_count,
        note_count: 0,
        affected_user_count: annotation_count,
        shelf_count: 0,
      }),
    )
  const openDialog = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Kelola buku' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: /Hapus buku/ }))
    return within(await screen.findByRole('alertdialog'))
  }

  it('shows no admin actions to a reader', async () => {
    open()
    await title()
    expect(screen.queryByRole('button', { name: 'Kelola buku' })).toBeNull()
  })

  it('asks for the title when annotations are lost, then returns to the same catalog', async () => {
    const deleted = vi.fn(() => new HttpResponse(null, { status: 204 }))
    server.use(impact(3), http.delete('*/api/books/:id', deleted))
    const { router } = open('/books/1', 'admin')
    const dialog = await openDialog()
    const field = await dialog.findByRole('textbox', { name: /Ketik judul/ })
    const confirm = dialog.getByRole<HTMLButtonElement>('button', { name: 'Hapus buku' })
    expect(confirm.disabled).toBe(true)
    await userEvent.type(field, 'peta  rempah')
    await userEvent.click(confirm)
    await screen.findByRole('heading', { name: 'Katalog' })
    expect(router.state.location.search).toBe('?q=peta')
    expect(deleted).toHaveBeenCalledOnce()
  })

  it('keeps the dialog open with the error when deleting fails', async () => {
    server.use(
      impact(0),
      http.delete('*/api/books/:id', () => failure(500, 'internal_error')),
    )
    open('/books/1', 'admin')
    const dialog = await openDialog()
    await dialog.findByText(/Belum ada yang membaca/)
    await userEvent.click(dialog.getByRole('button', { name: 'Hapus buku' }))
    await dialog.findByText('Pesan internal_error')
  })

  it('cannot delete without knowing the impact', async () => {
    server.use(http.get('*/api/books/:id/delete-impact', () => failure(500, 'internal_error')))
    open('/books/1', 'admin')
    const dialog = await openDialog()
    await dialog.findByText(/Dampak penghapusan gagal dimuat/)
    expect(dialog.getByRole<HTMLButtonElement>('button', { name: 'Hapus buku' }).disabled).toBe(
      true,
    )
  })
})

describe('content', () => {
  it('leaves out what is unknown', async () => {
    book = {
      ...book,
      authors: [],
      tags: [],
      series: null,
      series_index: null,
      page_count: 0,
      published_year: null,
      publisher: '',
      isbn: '',
      language: 'bukan-bahasa-!',
      description: '',
      cover_url: null,
      my_annotation_counts: { bookmarks: 0, highlights: 0, notes: 0 },
    }
    open()
    await title()
    expect(screen.getAllByRole('term').map((term) => term.textContent)).toEqual(['Ukuran PDF'])
  })

  it('links authors, tags and series to the catalog', async () => {
    book = { ...book, authors: ['A & B'], tags: ['puisi'], series: 'Pesisir', series_index: 2 }
    open()
    const href = async (name: string) =>
      (await screen.findByRole('link', { name })).getAttribute('href')
    expect(await href('A & B')).toBe('/?author=A+%26+B')
    expect(await href('puisi')).toBe('/?tag=puisi')
    expect(await href('Pesisir')).toBe('/?series=Pesisir')
  })

  it('shortens a very long description until asked', async () => {
    book.description = 'Panjang sekali. '.repeat(100)
    open()
    const button = await screen.findByRole('button', { name: 'Selengkapnya' })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    await userEvent.click(button)
    expect(screen.getByRole('button', { name: 'Lebih sedikit' })).toBeTruthy()
  })

  it.each(['/books/0', '/books/abc', '/books/1e3'])('does not ask for %s', async (path) => {
    open(path)
    await screen.findByRole('heading', { name: 'Buku tidak ditemukan' })
  })

  it('offers a retry when loading fails', async () => {
    server.use(http.get('*/api/books/:id', () => failure(500, 'internal_error'), { once: true }))
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Coba lagi' }))
    await title()
  })

  it('replaces the page when the book turns out to be deleted', async () => {
    const { client } = open()
    await title()
    server.use(http.get('*/api/books/:id', () => failure(404, 'not_found')))
    await act(() => client.invalidateQueries({ queryKey: ['books'] }))
    await screen.findByRole('heading', { name: 'Buku tidak ditemukan' })
  })
})
