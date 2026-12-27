import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { openedFrom } from '@/lib/came-from-app'
import { mockOperations } from '@/mocks/handlers.generated'
import { server } from '@/mocks/node'
import { Component as AnnotationsPage } from './AnnotationsPage'
import { BookAnnotations } from './BookAnnotations'
import { Component as BookAnnotationsPage } from './BookAnnotationsPage'
import { groupByBook } from './groups'
import { hasWords, readParams, writeParams } from './params'
import {
  IMPORT_MAX_BYTES,
  type AnnotatedBook,
  type AnnotationSearchItem,
  type AnnotationSearchPage,
  type BookAnnotations as Annotations,
  type BookRef,
  type ImportItem,
  type ImportReport,
} from './queries'
import type { BookDetail } from '@/features/book/queries'

const example = (id: string) =>
  Object.values(mockOperations.find((op) => op.operationId === id)!.responses[0]!.examples)[0]
const detail = example('getBook') as unknown as BookDetail

const bookRef = (id: number, title = `Buku ${id}`): BookRef => ({ id, title, cover_url: null, page_count: 100 })
const times = { created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }
const noteOf = (id: number, book_id: number, body: string, highlight_id: number | null = null) => ({
  ...{ id, book_id, highlight_id, page: 7, body, is_public: false },
  ...times,
})
const highlight = (id: number, book: BookRef, quote: string, note?: string): AnnotationSearchItem => ({
  type: 'highlight',
  book,
  highlight: {
    ...{ id, book_id: book.id, page: 12, color: 'green', quote, is_public: false },
    ...{ rects: [[0.1, 0.1, 0.5, 0.02]], note: note ? noteOf(id + 100, book.id, note, id) : null },
    ...times,
  },
})
const pageNote = (id: number, book: BookRef, body: string): AnnotationSearchItem => ({
  type: 'page_note',
  book,
  note: noteOf(id, book.id, body),
})

let answer: (query: URLSearchParams) => AnnotationSearchPage | Response
let searches: string[]
let annotated: AnnotatedBook[]
let overviews: number
let inBook: Annotations

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  searches = []
  annotated = []
  overviews = 0
  inBook = { book_id: 3, bookmarks: [], highlights: [], page_notes: [] }
  answer = () => ({ items: [], next_cursor: null })
  server.use(
    http.get('*/api/annotations', ({ request }) => {
      const { searchParams } = new URL(request.url)
      searches.push(searchParams.toString())
      const result = answer(searchParams)
      return result instanceof Response ? result : HttpResponse.json(result)
    }),
    http.get('*/api/annotations/books', () => {
      overviews++
      return HttpResponse.json({ items: annotated })
    }),
    http.get('*/api/books/:id/annotations', () => HttpResponse.json(inBook)),
    http.get('*/api/books/:id', ({ params }) =>
      HttpResponse.json({
        ...{ ...detail, id: Number(params.id), title: 'Peta Rempah' },
        my_annotation_counts: { bookmarks: 1, highlights: 1234, notes: 0 },
      }),
    ),
  )
})
afterEach(() => {
  vi.restoreAllMocks()
  server.resetHandlers()
})
afterAll(() => server.close())

function open(path = '/annotations', element = <AnnotationsPage />) {
  const client = createQueryClient()
  client.setDefaultOptions({ queries: { retry: false } })
  const router = createMemoryRouter(
    [
      { path: '/annotations', element },
      { path: '/annotations/:bookId', element: <BookAnnotationsPage /> },
      { path: '/books/:bookId', element: <h1>Detail</h1> },
      { path: '/', element: <h1>Katalog</h1> },
      { path: '/read/:bookId', element: <h1>Reader</h1> },
    ],
    { initialEntries: [path] },
  )
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { router, client }
}
const button = (name: string | RegExp) => screen.findByRole('button', { name })
const click = async (name: string | RegExp) => userEvent.click(await button(name))

describe('address', () => {
  it('keeps what it knows and ignores the rest', () => {
    const search = 'q=+angin+&type=note&color=green'
    const params = { q: 'angin', type: 'note', color: 'green' } as const
    expect(readParams(new URLSearchParams(search))).toEqual(params)
    expect(readParams(writeParams(params))).toEqual(params)
    expect(readParams(new URLSearchParams('q=+&type=x&color=pink'))).toEqual({})
  })

  it('knows when there is nothing to search for', () => {
    expect(hasWords('… !?')).toBe(false)
    expect(hasWords('angin')).toBe(true)
    expect(hasWords('風')).toBe(true)
  })
})

describe('groups', () => {
  const [one, two] = [bookRef(1), bookRef(2)]
  const item = (id: number, book: BookRef) => highlight(id, book, `k${id}`)

  it('never put anything above what is already there', () => {
    const first = { items: [item(1, one), item(2, two), item(3, one)], next_cursor: 'x' }
    const before = groupByBook([first])
    expect(before.map(({ book, items }) => [book.id, items.length])).toEqual([[1, 2], [2, 1]])
    // Buku terakhir berlanjut; buku pertama muncul lagi di bawah; yang ganda dibuang.
    const second = { items: [item(3, one), item(4, two), item(5, one)], next_cursor: null }
    const after = groupByBook([first, second])
    expect(after.map(({ book, items }) => [book.id, items.length])).toEqual([[1, 2], [2, 2], [1, 1]])
    expect(new Set(after.map(({ key }) => key)).size).toBe(3)
  })
})

describe('overview', () => {
  it('lists the books with how many of each, and leads to one', async () => {
    annotated = [
      { book: bookRef(3, 'Peta Rempah'), counts: { bookmarks: 2, highlights: 1234, notes: 0 } },
      { book: bookRef(4, 'Laut'), counts: { bookmarks: 0, highlights: 0, notes: 1 } },
    ]
    const { router } = open()
    const list = await screen.findByRole('list', { name: 'Buku dengan anotasi' })
    const links = within(list).getAllByRole('link')
    expect(links.map((link) => link.textContent)).toEqual([
      expect.stringContaining('2 bookmark1.234 highlight0 catatan'),
      expect.stringContaining('0 bookmark0 highlight1 catatan'),
    ])
    expect(searches).toEqual([])
    // Satu berkas export selalu tentang satu buku.
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull()
    await userEvent.click(links[0]!)
    await screen.findByRole('heading', { level: 1, name: 'Peta Rempah' })
    expect(router.state.location.pathname).toBe('/annotations/3')
  })

  it('says when there is nothing yet, or when it cannot be loaded', async () => {
    server.use(
      http.get(
        '*/api/annotations/books',
        () => HttpResponse.json({ error: { code: 'x', message: 'Rusak' } }, { status: 400 }),
        { once: true },
      ),
    )
    open()
    await screen.findByText('Anotasi gagal dimuat')
    await click('Coba lagi')
    await screen.findByText('Belum ada anotasi')
  })
})

describe('annotations of a book', () => {
  const book = bookRef(3)
  const marked = (id: number, page: number, label: string) => ({
    ...{ id, book_id: 3, page, label },
    created_at: times.created_at,
  })
  const some = (...items: AnnotationSearchItem[]) => ({
    highlights: items.flatMap((item) => (item.type === 'highlight' ? [item.highlight] : [])),
    page_notes: items.flatMap((item) => (item.type === 'page_note' ? [item.note] : [])),
  })
  const opens = () =>
    [...document.querySelectorAll('[data-opens]')].map((link) => link.getAttribute('href'))

  it('shows bookmarks, highlights and notes, each leading to its place', async () => {
    inBook = {
      ...{ book_id: 3, bookmarks: [marked(1, 2, 'mulai'), marked(2, 9, '')] },
      ...some(highlight(8, book, 'polos'), highlight(9, book, 'bernote', 'isi'), pageNote(5, book, 'laut')),
    }
    const { router } = open('/annotations/3')
    await screen.findByRole('tab', { name: 'Bookmark 2', selected: true })
    expect(opens()).toEqual(['/read/3?page=2', '/read/3?page=9'])
    screen.getByRole('link', { name: 'Halaman 9' })
    await userEvent.click(screen.getByRole('tab', { name: 'Highlight 2' }))
    expect(opens()).toEqual(['/read/3?page=12&highlight=8', '/read/3?page=12&highlight=9'])
    // Seperti jumlah di ringkasan: juga catatan pada highlight. Urut halaman.
    await userEvent.click(screen.getByRole('tab', { name: 'Catatan 2' }))
    expect(opens()).toEqual(['/read/3?page=7&note=5', '/read/3?page=12&highlight=9'])
    expect(router.state.location.search).toBe('?tab=note')
    expect(await button('Export')).toBeTruthy()
  })

  it('starts with the first kind there is', async () => {
    inBook = { ...inBook, ...some(highlight(8, book, 'polos')) }
    open('/annotations/3')
    await screen.findByRole('tab', { name: 'Highlight 1', selected: true })
  })

  it('goes back to the search it was opened from, also after changing tabs', async () => {
    inBook = { ...inBook, ...some(highlight(8, book, 'polos')) }
    answer = () => ({ items: [highlight(8, bookRef(3, 'Peta Rempah'), 'polos')], next_cursor: null })
    const { router } = open('/annotations?q=polos')
    await userEvent.click(await screen.findByRole('link', { name: 'Peta Rempah' }))
    await userEvent.click(await screen.findByRole('tab', { name: 'Catatan 0' }))
    await screen.findByText('Belum ada catatan di buku ini.')
    await userEvent.click(screen.getByRole('link', { name: 'Anotasi' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/annotations'))
    expect(router.state.location.search).toBe('?q=polos')
  })

  it('tells the book and the reader where they were opened from', async () => {
    inBook = { ...inBook, bookmarks: [marked(1, 2, 'mulai')] }
    const { router } = open('/annotations/3')
    await userEvent.click(await screen.findByRole('link', { name: 'mulai' }))
    expect(router.state.location.pathname).toBe('/read/3')
    expect(router.state.location.state).toEqual(openedFrom('/annotations/3'))
    await act(() => router.navigate(-1))
    await userEvent.click(await screen.findByRole('link', { name: 'Lihat detail buku' }))
    expect(router.state.location.pathname).toBe('/books/3')
    expect(router.state.location.state).toEqual(openedFrom('/annotations/3'))
  })

  it('offers no export of nothing', async () => {
    open('/annotations/3')
    await screen.findByText('Belum ada anotasi di buku ini')
    expect(await button('Import')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull()
  })

  it.each(['/annotations/3', '/annotations/x'])('says when there is no such book: %s', async (path) => {
    server.use(http.get('*/api/books/:id', () => HttpResponse.json({}, { status: 404 })))
    open(path)
    await screen.findByText('Buku tidak ditemukan')
  })
})

describe('search', () => {
  it('opens the reader at the page of an annotation', async () => {
    const book = bookRef(3, 'Peta Rempah')
    answer = () => ({
      items: [highlight(9, book, 'angin <b>setia</b>'), pageNote(5, book, 'tentang laut')],
      next_cursor: null,
    })
    const { router } = open('/annotations?type=highlight')
    const link = await screen.findByRole('link', { name: 'angin <b>setia</b>' })
    expect(link.getAttribute('href')).toBe('/read/3?page=12&highlight=9')
    const note = screen.getByRole('link', { name: 'Buka catatan di halaman 7' })
    expect(note.getAttribute('href')).toBe('/read/3?page=7&note=5')
    expect(screen.getByRole('link', { name: 'Peta Rempah' }).getAttribute('href')).toBe('/annotations/3')
    await userEvent.click(link)
    expect(router.state.location.state).toEqual(openedFrom('/annotations'))
  })

  it.each(['<javascript:alert(1)>', '[klik](javascript:alert(1))', '[a]\n\n[a]: javascript:alert(1)'])(
    'shows a note without its dangerous link: %s',
    async (body) => {
      const book = bookRef(3)
      answer = () => ({
        items: [highlight(1, book, body, body), pageNote(2, book, `**tebal** ${body}`)],
        next_cursor: null,
      })
      open('/annotations?type=note')
      await screen.findByText('tebal')
      for (const link of document.querySelectorAll('a'))
        expect(link.getAttribute('href')).toMatch(/^\/(read|annotations)\//)
    },
  )

  it('searches once for what was typed, and keeps it in the address', async () => {
    annotated = [{ book: bookRef(1), counts: { bookmarks: 1, highlights: 0, notes: 0 } }]
    const { router } = open()
    await screen.findByRole('link', { name: /Buku 1/ })
    await userEvent.type(screen.getByRole('searchbox'), 'angin')
    await screen.findByText('Tidak ada hasil untuk “angin”.')
    expect(searches).toEqual(['q=angin&limit=50'])
    expect(router.state.location.search).toBe('?q=angin')
    await click('Tampilkan semua buku')
    await screen.findByRole('link', { name: /Buku 1/ })
    expect(router.state.location.search).toBe('')
  })

  it('explains why punctuation finds nothing', async () => {
    open('/annotations?q=!!')
    await screen.findByText(/Tanda baca tidak bisa dicari/)
  })

  it('filters by kind and colour, each can be removed', async () => {
    const { router } = open()
    await click('Filter')
    const panel = await screen.findByRole('dialog', { name: 'Filter' })
    await userEvent.click(within(panel).getByRole('radio', { name: 'Catatan' }))
    await userEvent.click(within(panel).getByRole('radio', { name: 'Hijau' }))
    expect(router.state.location.search).toBe('?type=note&color=green')
    await waitFor(() => expect(searches.at(-1)).toBe('type=note&color=green&limit=50'))
    await userEvent.keyboard('{Escape}')
    await click('Filter, 2 aktif')
    await userEvent.keyboard('{Escape}')
    await click(/Hapus filter\s*Warna: Hijau/)
    expect(router.state.location.search).toBe('?type=note')
    await click('Tampilkan semua buku')
    await screen.findByText('Belum ada anotasi')
  })

  it('says so when it cannot be loaded', async () => {
    answer = () => HttpResponse.json({ error: { code: 'x', message: 'Rusak' } }, { status: 400 })
    open('/annotations?q=x')
    await screen.findByText('Anotasi gagal dimuat')
    answer = () => ({ items: [highlight(1, bookRef(1), 'kutipan')], next_cursor: null })
    await click('Coba lagi')
    await screen.findByText('kutipan')
  })
})

describe('import', () => {
  const report = (dry_run: boolean, change: Partial<ImportReport> = {}): ImportReport => ({
    dry_run,
    book: bookRef(1, 'Peta Rempah'),
    header: { exported_by: 'Citra', exported_at: '2026-01-02T00:00:00Z', book_title: 'Peta' } as never,
    summary: { total: 1503, added: 1200, skipped: 3, failed: 300 },
    items: [
      row(5, 'failed', { reason: 'Halaman 99 tidak ada di buku ini.', page: 99 }),
      row(9, 'added', { preview: '<img src=x> angin' }),
    ],
    ...change,
  })
  const row = (line: number, status: ImportItem['status'], change: Partial<ImportItem>) =>
    ({ line, status, kind: 'highlight', page: 1, preview: 'x', reason: null, ...change }) as ImportItem
  let received: { dryRun: string | null; body: string; type: string | null }[]
  let respond: (dryRun: boolean) => Response

  beforeEach(() => {
    received = []
    respond = (dryRun) => HttpResponse.json(report(dryRun))
    server.use(
      http.post('*/api/annotations/import', async ({ request }) => {
        const dryRun = new URL(request.url).searchParams.get('dry_run')
        const type = request.headers.get('Content-Type')
        received.push({ dryRun, type, body: await request.text() })
        return respond(dryRun === 'true')
      }),
    )
  })
  const file = (content = '# isi é') => new File([content], 'anotasi.md', { type: 'text/markdown' })
  async function choose(chosen = file()) {
    await click('Import')
    await button('Pilih berkas .md')
    await userEvent.upload(screen.getByLabelText('Berkas anotasi'), chosen)
  }

  it('shows what will happen, and why something fails, before anything is stored', async () => {
    open()
    await choose()
    const dialog = await screen.findByRole('dialog', { name: 'Pratinjau import' })
    expect(received).toEqual([{ dryRun: 'true', type: 'text/markdown', body: '# isi é' }])
    expect(dialog.textContent).toMatch(/akan ditambahkan1\.200/)
    expect(dialog.textContent).toContain('Halaman 99 tidak ada di buku ini.')
    expect(dialog.textContent).toContain('baris 5')
    // Dari ringkasan, bukan dari panjang daftarnya.
    expect(dialog.textContent).toContain('dan 299 lainnya')
    expect(dialog.textContent).toContain('dan 1.199 lainnya')
    expect(dialog.querySelector('img[src=x]')).toBeNull()

    const before = overviews
    await click('Import 1.200 anotasi')
    const done = await screen.findByRole('dialog', { name: 'Import selesai' })
    expect(received.map(({ dryRun, body }) => [dryRun, body])).toEqual([
      ['true', '# isi é'],
      ['false', '# isi é'],
    ])
    expect(done.textContent).toContain('Hanya Anda yang bisa melihat')
    await waitFor(() => expect(overviews).toBeGreaterThan(before)) // daftarnya diperbarui
    await click('Selesai')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('leads to the annotations unless none were stored', async () => {
    const added = { total: 1, added: 1, skipped: 0, failed: 0 }
    const failed = { ...added, added: 0, failed: 1 }
    respond = (dryRun) =>
      HttpResponse.json(report(dryRun, { summary: dryRun ? added : failed, items: [] }))
    open()
    await choose()
    await click('Import 1 anotasi')
    await screen.findByRole('dialog', { name: 'Import selesai' })
    expect(screen.queryByRole('link', { name: 'Lihat anotasi buku ini' })).toBeNull()
  })

  it('imports once when clicked twice', async () => {
    open()
    await choose()
    const confirm = await button('Import 1.200 anotasi')
    act(() => {
      confirm.click()
      confirm.click()
    })
    await screen.findByRole('dialog', { name: 'Import selesai' })
    expect(received.map(({ dryRun }) => dryRun)).toEqual(['true', 'false'])
    await screen.findByRole('link', { name: 'Lihat anotasi buku ini' })
  })

  it('offers nothing to confirm when everything is there already', async () => {
    const summary = { total: 3, added: 0, skipped: 3, failed: 0 }
    respond = (dryRun) => HttpResponse.json(report(dryRun, { summary, items: [] }))
    open()
    await choose()
    await screen.findByRole('dialog', { name: 'Pratinjau import' })
    expect(screen.queryByRole('button', { name: /^Import/ })).toBeNull()
    await button('Pilih berkas lain')
  })

  it('does not send a file that is too large', async () => {
    open()
    const large = file()
    Object.defineProperty(large, 'size', { value: IMPORT_MAX_BYTES + 1024 * 1024 })
    await choose(large)
    await screen.findByText('Berkas ini lebih besar dari 5 MB, batas untuk import.')
    expect(received).toEqual([])
  })

  it.each([
    [422, 'sha_mismatch', {}, /Bukunya tidak ada di perpustakaan ini/],
    [422, 'invalid_format', { line: 4 }, /Pesan server Periksa baris 4\./],
    [429, 'rate_limited', {}, /Pesan server|Terlalu/],
  ])('explains a refusal: %i %s', async (status, code, details, text) => {
    respond = () =>
      HttpResponse.json({ error: { code, message: 'Pesan server', details } }, { status })
    open()
    await choose()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toMatch(text)
    await button('Pilih berkas lain')
  })

  it('can be repeated when the answer got lost', async () => {
    respond = (dryRun) => (dryRun ? HttpResponse.json(report(true)) : HttpResponse.error())
    open()
    await choose()
    await click('Import 1.200 anotasi')
    expect((await screen.findByRole('alert')).textContent).toMatch(/tidak membuat duplikat/)
    respond = (dryRun) => HttpResponse.json(report(dryRun))
    await click('Import 1.200 anotasi')
    await screen.findByRole('dialog', { name: 'Import selesai' })
  })

  it('says when the file is about another book than the one on the page', async () => {
    const book = { ...detail, id: 2 }
    open('/annotations', <BookAnnotations book={book} />)
    await choose()
    await screen.findByText('Untuk buku lain:')
  })
})

describe('export', () => {
  let size = 10
  beforeEach(() => {
    size = 10
    URL.createObjectURL = vi.fn(() => 'blob:x')
    URL.revokeObjectURL = vi.fn()
    server.use(
      http.get('*/api/books/:id/annotations/export', () =>
        HttpResponse.text('x'.repeat(size), {
          headers: {
            'Content-Type': 'text/markdown; charset=utf-8',
            'Content-Disposition': 'attachment; filename="anotasi-peta-rempah.md"',
          },
        }),
      ),
    )
  })
  const downloads = () => {
    const names: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download)
    })
    return names
  }

  const openBook = () => {
    inBook = { ...inBook, bookmarks: [{ id: 1, book_id: 3, page: 1, label: '', created_at: times.created_at }] }
    open('/annotations/3')
  }

  it('downloads the annotations of the book', async () => {
    const names = downloads()
    openBook()
    await click('Export')
    const dialog = await screen.findByRole('dialog', { name: 'Export anotasi' })
    await within(dialog).findByText('1.234 highlight, 1 bookmark')
    await click('Unduh .md')
    await within(dialog).findByText(/anotasi-peta-rempah\.md \(1 KB\) diunduh/)
    expect(names).toEqual(['anotasi-peta-rempah.md'])
    expect(within(dialog).queryByRole('alert')).toBeNull()
  })

  it('leaves saving to the share sheet in the installed app on an iPhone', async () => {
    const share = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'standalone', { value: true, configurable: true })
    Object.defineProperty(navigator, 'share', { value: share, configurable: true })
    onTestFinished(() => {
      Reflect.deleteProperty(navigator, 'standalone')
      Reflect.deleteProperty(navigator, 'share')
    })
    const names = downloads()
    openBook()
    await click('Export')
    await click('Unduh .md')
    await screen.findByText(/anotasi-peta-rempah\.md \(1 KB\) siap disimpan/)
    await click('Simpan berkas')
    expect(share).toHaveBeenCalledWith({
      files: [expect.objectContaining({ name: 'anotasi-peta-rempah.md' })],
    })
    expect(names).toEqual([])
  })

  it('prefers the full name of a title in another script', async () => {
    const names = downloads()
    openBook()
    server.use(
      http.get('*/api/books/:id/annotations/export', () =>
        HttpResponse.text('x', {
          headers: {
            'Content-Disposition':
              "attachment; filename=\"buku-3-anotasi.md\"; filename*=UTF-8''%E9%9B%AA-anotasi.md",
          },
        }),
      ),
    )
    await click('Export')
    await click('Unduh .md')
    await screen.findByText(/雪-anotasi\.md/)
    expect(names).toEqual(['雪-anotasi.md'])
  })

  it('says when the book was deleted meanwhile', async () => {
    open('/annotations', <BookAnnotations book={{ ...detail, id: 1 }} />)
    server.use(http.get('*/api/books/:id', () => HttpResponse.json({}, { status: 404 })))
    await click('Export')
    await screen.findByText('Buku ini tidak lagi tersedia, begitu juga anotasinya.')
    expect(screen.queryByRole('button', { name: 'Coba lagi' })).toBeNull()
    await click('Selesai')
  })

  it('warns when the file is too large to be imported again', async () => {
    downloads()
    size = IMPORT_MAX_BYTES + 1
    openBook()
    await click('Export')
    await click('Unduh .md')
    expect((await screen.findByRole('alert')).textContent).toMatch(/tidak bisa diimpor kembali/)
  })
})

describe('on the page of a book', () => {
  it('leads to its annotations, and offers no export of nothing', async () => {
    const counts = { bookmarks: 2, highlights: 3, notes: 1 }
    open('/annotations', <BookAnnotations book={{ ...detail, id: 4, my_annotation_counts: counts }} />)
    const link = await screen.findByRole('link', { name: '3 highlight, 1 catatan, 2 bookmark' })
    expect(link.getAttribute('href')).toBe('/annotations/4')
    expect(await button('Export')).toBeTruthy()
  })

  it('still offers import without any', async () => {
    const counts = { bookmarks: 0, highlights: 0, notes: 0 }
    open('/annotations', <BookAnnotations book={{ ...detail, my_annotation_counts: counts }} />)
    await screen.findByText('Belum ada di buku ini.')
    expect(await button('Import')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull()
  })
})
