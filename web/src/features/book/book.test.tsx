import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { setSessionCheck } from '@/api/client'
import { createQueryClient } from '@/app/query-client'
import { Toaster } from '@/components/Toaster'
import { toast } from '@/components/toast'
import { currentUserQuery, type User } from '@/features/auth/current-user'
import { fromApp, openedFrom } from '@/lib/came-from-app'
import { mockOperations } from '@/mocks/handlers.generated'
import { server } from '@/mocks/node'
import { Component as BookDetailPage } from './BookDetailPage'
import { matchesTitle, titleToType } from './confirm-title'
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
  book = { ...base, id: 1, title: 'Peta Rempah', progress: null, download_allowed: true }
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

function open(path = '/books/1', role: User['role'] = 'reader', state: object = fromApp) {
  const client = createQueryClient()
  client.setDefaultOptions({ queries: { retry: false } })
  client.setQueryData(currentUserQuery.queryKey, { id: 2, role } as User)
  book.can_edit = role === 'admin'
  const router = createMemoryRouter(
    [
      { path: '/', element: <h1>Beranda</h1> },
      { path: '/catalog', element: <h1>Katalog</h1> },
      { path: '/books/:bookId', element: <BookDetailPage /> },
      { path: '/read/:bookId', element: <h1>Reader</h1> },
      { path: '/annotations', element: <h1>Anotasi</h1> },
    ],
    { initialEntries: ['/catalog?q=peta', { pathname: path, state }], initialIndex: 1 },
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

it('asks for the internet, and does not call a book deleted that is not on this device after all', async () => {
  onlineManager.setOnline(false)
  onTestFinished(() => {
    onlineManager.setOnline(true)
    localStorage.removeItem('agam.offline.2')
  })
  localStorage.setItem('agam.offline.2', '[1]')
  server.use(http.get('*/api/books/:id', () => HttpResponse.error()))
  open()
  await screen.findByRole('heading', { name: 'Butuh internet' })
  expect(screen.getByRole('link', { name: 'Kembali ke katalog' })).toBeTruthy()
  expect(screen.queryByText(/dihapus/)).toBeNull()
})

it.each([
  ['reader', 'Hanya terlihat oleh Anda dan admin'],
  ['admin', 'Hanya terlihat oleh pengunggahnya dan admin'],
] as const)('tells a %s who can see a private book', async (role, text) => {
  book.is_private = true
  open('/books/1', role)
  await title()
  expect(screen.getByText('Privat').parentElement!.textContent).toBe(`Privat${text}`)
})

it('says nothing about who can see any other book', async () => {
  open()
  await title()
  expect(screen.queryByText(/Privat|Hanya terlihat/)).toBeNull()
})

it.each([
  ['Siti Rahma', { display_name: 'Siti Rahma', is_you: false }],
  ['Anda', { display_name: 'Budi', is_you: true }],
])('names the uploader: %s', async (name, uploader) => {
  book.uploader = uploader
  open()
  await title()
  const label = screen.getByText('Diunggah oleh')
  expect(label.nextElementSibling!.textContent).toBe(name)
  expect(within(label.parentElement!).queryByRole('link')).toBeNull()
})

it.each([
  ['nobody is recorded', null],
  ['the server is older than this app', undefined],
])('says nothing about the uploader when %s', async (_, uploader) => {
  book.uploader = uploader as null
  open()
  await title()
  expect(screen.getByText('Ukuran PDF')).toBeTruthy()
  expect(screen.queryByText('Diunggah oleh')).toBeNull()
})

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

  it('opens a finished book without touching its status or position', async () => {
    book.progress = progress({ status: 'finished', page: 400 })
    const { router } = open()
    await userEvent.click(await screen.findByRole('link', { name: 'Buka buku' }))
    expect(router.state.location.pathname).toBe('/read/1')
    expect(writes).toEqual([])
  })

  it('starts over only when asked, and sends no status so that "finished" stays', async () => {
    book = { ...book, page_count: 400, progress: progress({ status: 'finished', page: 400 }) }
    const { router } = open()
    await userEvent.click(await screen.findByRole('button', { name: 'Baca dari awal' }))
    await screen.findByRole('heading', { name: 'Reader' })
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({ page: 1, percentage: 0.25 })
    expect(writes[0]).not.toHaveProperty('status')
    expect(router.state.location.pathname).toBe('/read/1')
  })

  it('offers the stored position of a book marked as unread', async () => {
    book = { ...book, page_count: 400, progress: progress({ status: 'unread' }) }
    open()
    await screen.findByRole('link', { name: 'Lanjutkan · hlm. 120' })
    expect(screen.getByRole('button', { name: 'Baca dari awal' })).toBeTruthy()
  })

  it('stays on the page when starting over cannot be stored', async () => {
    book = { ...book, page_count: 400, progress: progress({ status: 'finished' }) }
    server.use(http.put('*/api/books/:id/progress', () => HttpResponse.error()))
    const { router } = open()
    await userEvent.click(await screen.findByRole('button', { name: 'Baca dari awal' }))
    await says(/Progres belum tersimpan\. Tidak dapat terhubung/)
    expect(router.state.location.pathname).toBe('/books/1')
  })

  it('cannot start over without a page count', async () => {
    book = { ...book, page_count: 0, progress: progress({ status: 'finished' }) }
    open()
    await screen.findByRole('link', { name: 'Buka buku' })
    expect(screen.queryByRole('button', { name: 'Baca dari awal' })).toBeNull()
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
    await screen.findByRole('link', { name: 'Buka buku' })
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
    await screen.findByRole('link', { name: /^Lanjutkan · hlm/ })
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

  it('leaves a changed account to the page that replaces this one', async () => {
    const error = vi.spyOn(toast, 'error')
    onTestFinished(setSessionCheck(() => Promise.resolve(false)))
    const { client } = open()
    await choose('Selesai')
    await waitFor(() => expect(client.getMutationCache().getAll()[0]?.state.status).toBe('error'))
    expect(writes).toEqual([])
    expect(error).not.toHaveBeenCalled()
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

describe('the way back', () => {
  it.each<[string, User['role'], string, string]>([
    ['/admin/upload', 'admin', 'Unggah buku', '/admin/upload'],
    ['/admin/upload', 'contributor', 'Unggah buku', '/admin/upload'],
    ['/admin/books', 'admin', 'Koleksi', '/admin/books'],
    ['/admin/books', 'contributor', 'Katalog', '/catalog'],
    // Riwayat browser dari sebelum ganti akun.
    ['/admin/upload', 'reader', 'Katalog', '/catalog'],
    ['/annotations/1', 'reader', 'Anotasi', '/annotations/1'],
    ['/', 'reader', 'Beranda', '/'],
    ['/annotations/2', 'reader', 'Katalog', '/catalog'],
  ])('from %s as %s is "%s"', async (from, role, name, to) => {
    const { router } = open('/books/1', role, openedFrom(from))
    await title()
    const back = screen.getByRole('link', { name })
    expect(back.getAttribute('href')).toBe(to)
    if (to === '/catalog') return
    await userEvent.click(back)
    // Mundur di riwayat, bukan halaman baru.
    await waitFor(() => expect(router.state.location.search).toBe('?q=peta'))
  })
})

describe('download', () => {
  it('is not offered to a reader until an admin allows it', async () => {
    book = { ...book, download_allowed: false }
    open()
    await title()
    expect(screen.queryByRole('link', { name: 'Unduh PDF' })).toBeNull()
  })

  it('is always offered to an admin', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    book = { ...book, download_allowed: false }
    open('/books/1', 'admin')
    await userEvent.click(await screen.findByRole('link', { name: 'Unduh PDF' }))
    await waitFor(() => expect(click).toHaveBeenCalledOnce())
  })

  it('stops when the permission was taken away meanwhile', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    open()
    const link = await screen.findByRole('link', { name: 'Unduh PDF' })
    book = { ...book, download_allowed: false }
    await userEvent.click(link)
    await says(/menonaktifkan unduhan/)
    expect(click).not.toHaveBeenCalled()
    expect(screen.queryByRole('link', { name: 'Unduh PDF' })).toBeNull()
  })

  it('is offered where it is allowed, after checking that the book is still there', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    open()
    await userEvent.click(await screen.findByRole('link', { name: 'Unduh PDF' }))
    await waitFor(() => expect(click).toHaveBeenCalledOnce())
    expect((click.mock.contexts[0] as HTMLAnchorElement).getAttribute('href')).toBe(
      '/api/books/1/file?disposition=attachment',
    )
  })

  it('shows that it is working, and starts only once', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    open()
    await title()
    let send = () => {}
    const held = new Promise<void>((resolve) => (send = resolve))
    server.use(
      http.get('*/api/books/:id', async () => {
        await held
        return HttpResponse.json(book)
      }),
    )
    const link = screen.getByRole('link', { name: 'Unduh PDF' })
    await userEvent.click(link)
    await waitFor(() => expect(link.getAttribute('aria-busy')).toBe('true'))
    await userEvent.click(link)
    act(() => send())
    await waitFor(() => expect(link.getAttribute('aria-busy')).toBeNull())
    expect(click).toHaveBeenCalledOnce()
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
        review_count: 0,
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

  it('allows the download for readers', async () => {
    book = { ...book, download_allowed: false }
    const sent: unknown[] = []
    server.use(
      http.patch('*/api/books', async ({ request }) => {
        sent.push(await request.json())
        book = { ...book, download_allowed: true }
        return HttpResponse.json({ changed_count: 1 })
      }),
    )
    open('/books/1', 'admin')
    const allow = async () => {
      await userEvent.click(await screen.findByRole('button', { name: 'Kelola buku' }))
      return screen.findByRole('menuitemcheckbox', { name: 'Izinkan unduhan' })
    }
    const item = await allow()
    expect(item.getAttribute('aria-checked')).toBe('false')
    await userEvent.click(item)
    await says(/Unduhan diizinkan/)
    expect(sent).toEqual([{ ids: [1], download_allowed: true }])
    expect((await allow()).getAttribute('aria-checked')).toBe('true')
  })

  it('offers them to the contributor who uploaded the book', async () => {
    const { client } = open('/books/1', 'contributor')
    await title()
    expect(screen.queryByRole('button', { name: 'Kelola buku' })).toBeNull()
    book.can_edit = true
    await act(() => client.invalidateQueries())
    await userEvent.click(await screen.findByRole('button', { name: 'Kelola buku' }))
    expect(await screen.findByRole('menuitem', { name: 'Edit buku' })).toBeTruthy()
    // Izin unduhan hanya diatur admin.
    expect(screen.queryByRole('menuitemcheckbox')).toBeNull()
  })

  it('asks for the title when annotations are lost, then returns to the same catalog', async () => {
    const deleted = vi.fn(() => new HttpResponse(null, { status: 204 }))
    server.use(impact(3), http.delete('*/api/books/:id', deleted))
    const { router } = open('/books/1', 'admin')
    const dialog = await openDialog()
    const field = await dialog.findByRole('textbox', {
      name: 'Ketik “Peta Rempah” untuk melanjutkan',
    })
    const confirm = dialog.getByRole<HTMLButtonElement>('button', { name: 'Hapus buku' })
    expect(confirm.disabled).toBe(true)
    await userEvent.type(field, 'peta  rempah')
    await userEvent.click(confirm)
    await screen.findByRole('heading', { name: 'Katalog' })
    expect(router.state.location.search).toBe('?q=peta')
    expect(deleted).toHaveBeenCalledOnce()
  })

  it('does not return to the annotations of the deleted book', async () => {
    server.use(
      impact(0),
      http.delete('*/api/books/:id', () => new HttpResponse(null, { status: 204 })),
    )
    const { router } = open('/books/1', 'admin', openedFrom('/annotations/1'))
    const dialog = await openDialog()
    await dialog.findByText(/Belum ada yang membaca/)
    await userEvent.click(dialog.getByRole('button', { name: 'Hapus buku' }))
    await screen.findByRole('heading', { name: 'Anotasi' })
    expect(router.state.location.pathname).toBe('/annotations')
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

  it('does not trust the impact from an earlier opening', async () => {
    server.use(impact(0))
    open('/books/1', 'admin')
    const first = await openDialog()
    await first.findByText(/Belum ada yang membaca/)
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())

    let release = () => {}
    const waiting = new Promise<void>((resolve) => (release = resolve))
    server.use(
      http.get('*/api/books/:id/delete-impact', async () => {
        await waiting
        return undefined // diteruskan ke handler di bawahnya
      }),
    )
    const again = await openDialog()
    const confirm = again.getByRole<HTMLButtonElement>('button', { name: 'Hapus buku' })
    expect(again.queryByText(/Belum ada yang membaca/)).toBeNull()
    expect(confirm.disabled).toBe(true)
    release()
    await again.findByText(/Belum ada yang membaca/)
    expect(confirm.disabled).toBe(false)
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
      uploader: null,
    }
    open()
    await title()
    expect(screen.getAllByRole('term').map((term) => term.textContent)).toEqual(['Ukuran PDF'])
  })

  it('links authors, tags, series, publisher and language to the catalog', async () => {
    book = { ...book, authors: ['A & B'], tags: ['puisi'], series: 'Pesisir', series_index: 2 }
    book = { ...book, publisher: 'Media, Inc.', language: 'en' }
    open()
    const href = async (name: string) =>
      (await screen.findByRole('link', { name })).getAttribute('href')
    expect(await href('A & B')).toBe('/catalog?author=A+%26+B')
    expect(await href('puisi')).toBe('/catalog?tag=puisi')
    expect(await href('Pesisir')).toBe('/catalog?series=Pesisir')
    expect(await href('Media, Inc.')).toBe('/catalog?publisher=Media%2C+Inc.')
    expect(await href('Inggris')).toBe('/catalog?language=en')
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

describe('the title to type', () => {
  const LONG = 'Prosiding Seminar Nasional Pengelolaan Arsip Digital, Perpustakaan Komunitas'
  const volume = (end: string) =>
    `Ensiklopedia Tumbuhan Obat Nusantara dan Khasiatnya bagi Kesehatan ${end}`
  const INVISIBLE = '\u200b\u3164 \u2060\u2800'

  it.each([
    ['Peta Rempah', 'Peta Rempah'],
    [
      'Sejarah: Sebuah Pengantar Singkat – Edisi Kedua',
      'Sejarah: Sebuah Pengantar Singkat – Edisi Kedua',
    ],
    ['a'.repeat(60), 'a'.repeat(60)],
    [LONG, 'Prosiding Seminar Nasional Perpustakaan Komunitas'],
    [volume('Jilid 3'), 'Ensiklopedia Tumbuhan Obat Jilid 3'],
    [volume('Jilid 3 untuk Pembaca Muda'), 'Ensiklopedia Tumbuhan Obat Jilid 3 Pembaca Muda'],
    [volume('Jilid Tiga untuk Pembaca Muda'), 'Ensiklopedia Tumbuhan Obat Jilid Tiga Pembaca Muda'],
    [volume('Vol. Dua untuk Pembaca Muda'), 'Ensiklopedia Tumbuhan Obat Vol. Dua Pembaca Muda'],
    [volume('Jilid IV: Akar dan Umbi'), 'Ensiklopedia Tumbuhan Obat Jilid IV: dan Umbi'],
    [INVISIBLE, 'hapus'],
  ])('of "%s" is "%s"', (title, expected) => expect(titleToType(title)).toBe(expected))

  it.each([
    ['prosiding seminar  nasional perpustakaan komunitas', LONG],
    [LONG, LONG],
    ['ensiklopedia tumbuhan obat jilid 3', volume('Jilid 3')],
    [`Kitab "Jum'at" - Edisi 2...`, 'Kitab “Jum’at” – Edisi 2…'],
    ['Cafe\u0301 Senja', 'Caf\u00e9 Senja'],
    ['Peta Rempah', 'Peta\u200b Rempah'],
    ['hapus', INVISIBLE],
  ])('accepts "%s"', (typed, title) => expect(matchesTitle(typed, title)).toBe(true))

  it.each([
    ['', 'Peta Rempah'],
    ['', INVISIBLE],
    [INVISIBLE, INVISIBLE],
    ['Peta', 'Peta Rempah'],
    ['Peta Rempah Baru', 'Peta Rempah'],
    ['Prosiding Seminar Nasional Pengelolaan', LONG],
    ['Ensiklopedia Tumbuhan Obat', volume('Jilid 3')],
    ['Ensiklopedia Tumbuhan Obat Jilid 4', volume('Jilid 3')],
    [volume('Jilid 4'), volume('Jilid 3')],
    ['Ensiklopedia Tumbuhan Obat Jilid Empat', volume('Jilid Tiga')],
    ['Ensiklopedia Tumbuhan Obat Pembaca Muda', volume('Jilid Tiga untuk Pembaca Muda')],
  ])('refuses "%s" for "%s"', (typed, title) => expect(matchesTitle(typed, title)).toBe(false))
})
