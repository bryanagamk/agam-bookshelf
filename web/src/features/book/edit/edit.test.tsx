import { Blob as NodeBlob } from 'node:buffer'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { toast } from '@/components/toast'
import { currentUserQuery, type User } from '@/features/auth/current-user'
import { useLogout } from '@/features/auth/use-logout'
import { fromApp } from '@/lib/came-from-app'
import { server } from '@/mocks/node'
import { Component as BookEditPage } from '../BookEditPage'
import { bookQuery, type BookDetail } from '../queries'
import { changesOf, check, toValues, type BookValues } from './book-form'
import { coverSize } from './cover-image'

const BOOK: BookDetail = {
  id: 7,
  title: 'Peta Rempah',
  authors: ['Ratna Wulandari', 'Bagus Hartono'],
  tags: ['sejarah'],
  series: 'Trilogi Pesisir',
  series_index: 1.5,
  language: 'id',
  published_year: 1998,
  page_count: 200,
  download_allowed: false,
  is_private: false,
  cover_url: '/api/books/7/cover?v=1',
  progress: null,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  description: '',
  isbn: '',
  publisher: 'Pustaka Pesisir',
  file_size_bytes: 1000,
  file_sha256: '0'.repeat(64),
  my_annotation_counts: { bookmarks: 0, highlights: 0, notes: 0 },
  my_shelf_ids: [],
  can_edit: true,
  uploader: null,
}
/** Hampir tanpa metadata, seperti banyak PDF hasil pindai. */
const BARE = { ...BOOK, authors: [], tags: [], series: null, series_index: null, publisher: '' }

let book: BookDetail
/** Yang diterima server. */
let sent: unknown[]
let searches: string[]
const failure = (status: number, code: string, details?: object) =>
  HttpResponse.json({ error: { code, message: `Pesan ${code}`, details } }, { status })
const names = (all: string[]) =>
  http.get('*/api/:kind', ({ request, params }) => {
    if (!['authors', 'tags', 'series'].includes(String(params.kind))) return
    const q = new URL(request.url).searchParams.get('q') ?? ''
    const found = all.filter((name) => name.toLowerCase().startsWith(q.toLowerCase()))
    const items = found.map((name, id) => ({ id: id + 1, name, book_count: 1 }))
    return HttpResponse.json({ items, next_cursor: null })
  })
const CANDIDATE = {
  source: 'open_library',
  source_id: 'OL1W',
  title: 'Peta Rempah Nusantara',
  authors: ['Ratna Wulandari'],
  description: 'Tentang jalur rempah.',
  isbn: '9786020000001',
  publisher: null,
  published_year: 2001,
  language: null,
  cover_image_url: null,
  tags: [] as string[],
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  book = BOOK
  sent = []
  searches = []
  server.use(
    http.get('*/api/books/7', () => HttpResponse.json(book)),
    http.patch('*/api/books/7', async ({ request }) => {
      const change = (await request.json()) as Partial<BookDetail>
      sent.push(change)
      return HttpResponse.json({ ...book, ...change })
    }),
    http.put('*/api/books/7/cover', async ({ request }) => {
      sent.push([request.headers.get('Content-Type'), (await request.arrayBuffer()).byteLength])
      return HttpResponse.json({ ...book, cover_url: '/api/books/7/cover?v=2' })
    }),
    http.get('*/api/books/7/enrich', ({ request }) => {
      const query = Object.fromEntries(new URL(request.url).searchParams)
      searches.push(JSON.stringify(query))
      return HttpResponse.json({
        // Seperti server: tanpa `author`, penulis buku yang tersimpan yang dipakai.
        query: {
          isbn: null,
          title: null,
          ...query,
          author: (query.author ?? book.authors[0]) || null,
        },
        candidates: query.title === 'Kosong' ? [] : [CANDIDATE],
      })
    }),
    names(['Ratna Dewi', 'Ratna Wulandari', 'Trilogi Gunung']),
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
  server.resetHandlers()
})
afterAll(() => server.close())

function LogoutButton() {
  const logout = useLogout()
  return <button onClick={() => logout.mutate()}>Keluar</button>
}

async function open(client = createQueryClient(), hasForm = true) {
  client.setDefaultOptions({ queries: { retry: false } })
  const router = createMemoryRouter(
    [
      { path: '/books/:bookId', element: <h1>Detail</h1> },
      {
        path: '/books/:bookId/edit',
        element: (
          <>
            <BookEditPage />
            <LogoutButton />
          </>
        ),
      },
      { path: '/login', element: <h1>Masuk</h1> },
    ],
    { initialEntries: ['/books/7', { pathname: '/books/7/edit', state: fromApp }] },
  )
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  if (hasForm) await screen.findByLabelText('Judul')
  return router
}
const click = async (role: string, name: string | RegExp) =>
  userEvent.click(await screen.findByRole(role, { name }))
const type = async (label: string, text: string) => {
  const field = await screen.findByLabelText(label)
  await userEvent.clear(field)
  if (text) await userEvent.type(field, text)
}
const save = () => click('button', 'Simpan')
const detail = () => screen.findByRole('heading', { name: 'Detail' })
const valueOf = (label: string) => screen.getByLabelText<HTMLInputElement>(label).value

describe('what is sent', () => {
  const before = toValues(BOOK)
  const changed = (change: Partial<BookValues>) => changesOf(before, { ...before, ...change })

  it('is only what changed', () => {
    expect(changed({})).toEqual({})
    expect(changed({ title: ' Peta Rempah ', series_index: '1.5' })).toEqual({})
    expect(changed({ isbn: '978-602-00-0000-1' })).toEqual({ isbn: '9786020000001' })
    // Bersama serinya: admin lain bisa sudah menghapusnya.
    expect(changed({ series_index: '2' })).toEqual({ series: 'Trilogi Pesisir', series_index: 2 })
    expect(changed({ series_index: '' })).toEqual({ series_index: null })
    // Nomor tanpa seri ditolak server.
    expect(changed({ series: ' ' })).toEqual({ series: null })
    expect(changed({ published_year: '', publisher: '', authors: [], tags: [] })).toEqual({
      published_year: null,
      publisher: '',
      authors: [],
      tags: [],
    })
  })

  it('may be empty, except for the title', () => {
    const empty = { ...toValues(BARE), published_year: '', description: '', isbn: '' }
    expect(check(empty)).toEqual({})
    expect(check({ ...empty, title: ' ' })).toEqual({ title: 'Judul harus diisi.' })
  })

  it.each<[keyof BookValues, string | string[]]>([
    ['isbn', '12345'],
    ['published_year', 'tahun 1998'],
    ['published_year', '2101'],
    ['series_index', 'dua'],
    ['publisher', 'x'.repeat(201)],
    ['tags', ['x'.repeat(51)]],
    ['authors', Array.from({ length: 21 }, String)],
  ])('refuses %s "%s"', (name, value) =>
    expect(Object.keys(check({ ...before, [name]: value }))).toEqual([name]),
  )
})

it('does not refuse what is stored already', () => {
  const before = toValues({ ...BOOK, series_index: 1234567.12345 })
  expect(check(before, before)).toEqual({})
  expect(check({ ...before, title: 'Baru' }, before)).toEqual({})
  expect(Object.keys(check({ ...before, series_index: '1234567,1234' }, before))).toEqual([
    'series_index',
  ])
})

it('shrinks covers to what the server accepts', () => {
  expect(coverSize(400, 600)).toEqual({ width: 400, height: 600 })
  expect(coverSize(3000, 4500)).toEqual({ width: 600, height: 900 })
  const tall = coverSize(1000, 20_000)
  expect(tall.width * tall.height).toBeLessThanOrEqual(1_500_000)
})

describe('the form', () => {
  it('is refused for a book of somebody else', async () => {
    book = { ...BOOK, can_edit: false }
    await open(undefined, false)
    expect(await screen.findByRole('heading', { name: 'Buku ini bukan unggahan Anda' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Simpan' })).toBeNull()
  })

  it('saves the changes and goes back', async () => {
    const router = await open()
    await type('Judul', 'Peta Rempah Baru')
    await type('Penerbit', '')
    await save()
    await detail()
    expect(sent).toEqual([{ title: 'Peta Rempah Baru', publisher: '' }])
    expect(router.state.historyAction).toBe('POP')
  })

  it('explains what making the book private does, and sends only that', async () => {
    await open()
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /Semua pembaca/ }).checked).toBe(true)
    expect(screen.queryByText(/langsung hilang/)).toBeNull()
    await click('radio', /Hanya saya dan admin/)
    expect(screen.getByText(/langsung hilang dari katalog.*tidak dihapus/)).toBeTruthy()
    await save()
    await detail()
    expect(sent).toEqual([{ is_private: true }])
  })

  it('makes a private book visible to everybody again', async () => {
    book = { ...BOOK, is_private: true }
    const client = createQueryClient()
    client.setQueryData(currentUserQuery.queryKey, { id: 1, role: 'admin' } as User)
    await open(client)
    // Bukan "saya": admin juga mengelola buku orang lain.
    const only = screen.getByRole<HTMLInputElement>('radio', { name: /Hanya pengunggah dan admin/ })
    expect(only.checked).toBe(true)
    await click('radio', /Semua pembaca/)
    expect(screen.getByText(/semua pembaca langsung bisa menemukan/)).toBeTruthy()
    await save()
    await detail()
    expect(sent).toEqual([{ is_private: false }])
  })

  it('saves next to a number that it would not accept itself', async () => {
    book = { ...BOOK, series_index: 1234567.12345 }
    await open()
    await type('Judul', 'Baru')
    await save()
    await detail()
    expect(sent).toEqual([{ title: 'Baru' }])
  })

  it('sends nothing when nothing changed', async () => {
    await open()
    await save()
    await detail()
    expect(sent).toEqual([])
  })

  it('adds and removes authors, with suggestions', async () => {
    await open()
    await click('button', 'Hapus penulis Bagus Hartono')
    const field = screen.getByRole('combobox', { name: 'Penulis' })
    await userEvent.type(field, 'ratna')
    // Yang sudah dipilih tidak diusulkan lagi.
    await screen.findByRole('option', { name: 'Ratna Dewi' })
    expect(screen.queryByRole('option', { name: 'Ratna Wulandari' })).toBeNull()
    await userEvent.keyboard('{ArrowDown}{Enter}')
    await userEvent.type(field, 'Dr. Siti, M.Si.{Enter}')
    await userEvent.type(field, 'Tertinggal')
    await save()
    await detail()
    expect(sent).toEqual([
      { authors: ['Ratna Wulandari', 'Ratna Dewi', 'Dr. Siti, M.Si.', 'Tertinggal'] },
    ])
  })

  it('asks for a number only for a book in a series', async () => {
    book = BARE
    await open()
    expect(screen.queryByLabelText('Nomor di seri')).toBeNull()
    await userEvent.type(screen.getByRole('combobox', { name: 'Seri' }), 'Tri')
    await click('option', 'Trilogi Gunung')
    await type('Nomor di seri', '2,5')
    await save()
    await detail()
    expect(sent).toEqual([{ series: 'Trilogi Gunung', series_index: 2.5 }])
  })

  it('points at the first wrong field', async () => {
    await open()
    await type('Judul', '')
    await type('ISBN', '12')
    await save()
    await screen.findByText('Judul harus diisi.')
    screen.getByText('ISBN terdiri dari 10 atau 13 angka.')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Judul')))
    expect(sent).toEqual([])
  })

  it('shows what the server refuses, and keeps the text', async () => {
    const details = { fields: { title: 'tidak boleh hanya berisi karakter yang tidak terlihat' } }
    server.use(http.patch('*/api/books/7', () => failure(422, 'validation_failed', details)))
    await open()
    await type('Judul', 'Baru')
    await save()
    await screen.findByText(/^Isian ini tidak boleh hanya berisi/)
    expect(valueOf('Judul')).toBe('Baru')
  })
})

describe('leaving with unsaved changes', () => {
  it('asks first', async () => {
    const router = await open()
    await type('Judul', 'Baru')
    await act(() => router.navigate(-1))
    await click('button', 'Lanjut mengedit')
    expect(valueOf('Judul')).toBe('Baru')
    await click('button', 'Batal')
    await click('button', 'Buang')
    await detail()
    expect(sent).toEqual([])
  })

  it('does not ask without changes', async () => {
    const router = await open()
    await type('Judul', 'Peta Rempah')
    await act(() => router.navigate(-1))
    await detail()
  })
})

describe('typing that is not saved yet', () => {
  const asked = () => screen.findByRole('alertdialog', { name: 'Buang perubahan?' })
  const reload = () => {
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }

  it.each(['Penulis', 'Tag'])('includes text left in %s', async (label) => {
    const router = await open()
    expect(reload()).toBe(false)
    await userEvent.type(screen.getByRole('combobox', { name: label }), 'Pramoedya')
    expect(reload()).toBe(true)
    await act(() => router.navigate(-1))
    await asked()
    expect(router.state.location.pathname).toBe('/books/7/edit')
  })

  // Safari iOS: ketukan pada Simpan tidak selalu memindahkan fokus dari kotaknya.
  const submitWithoutBlur = async (label: string, text: string) => {
    const field = screen.getByRole<HTMLInputElement>('combobox', { name: label })
    await userEvent.type(field, text)
    act(() => field.form!.requestSubmit())
    return field
  }

  it.each([
    ['Penulis', 'authors'],
    ['Tag', 'tags'],
  ] as const)('is saved from %s even when the field keeps the focus', async (label, name) => {
    await open()
    await submitWithoutBlur(label, '  Pramoedya   Ananta ')
    await detail()
    expect(sent).toEqual([{ [name]: [...BOOK[name], 'Pramoedya Ananta'] }])
  })

  it('is checked first when the field keeps the focus', async () => {
    await open()
    const field = await submitWithoutBlur('Tag', 'x'.repeat(51))
    await screen.findByText('Setiap tag paling panjang 50 karakter.')
    expect(sent).toEqual([])
    expect(field.value).toBe('')
    expect(reload()).toBe(true)
    await click('button', `Hapus tag ${'x'.repeat(51)}`)
    await save()
    await detail()
    expect(sent).toEqual([])
  })

  it('is not added twice when the field keeps the focus', async () => {
    const success = vi.spyOn(toast, 'success')
    await open()
    await submitWithoutBlur('Tag', ` ${BOOK.tags[0]} `)
    await detail()
    expect(sent).toEqual([])
    expect(success).not.toHaveBeenCalled()
    success.mockRestore()
  })

  it('is asked about before logging out', async () => {
    const logout = vi.fn(() => new HttpResponse(null, { status: 204 }))
    server.use(http.post('*/api/auth/logout', logout))
    await open()
    await type('Judul', 'Baru')
    await click('button', 'Keluar')
    await asked()
    expect(logout).not.toHaveBeenCalled()
    await click('button', 'Lanjut mengedit')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(valueOf('Judul')).toBe('Baru')
    expect(logout).not.toHaveBeenCalled()
    await click('button', 'Keluar')
    await click('button', 'Buang')
    await screen.findByRole('heading', { name: 'Masuk' })
    expect(logout).toHaveBeenCalledTimes(1)
  })

  it('is still asked about after a logout that failed', async () => {
    server.use(http.post('*/api/auth/logout', () => failure(500, 'internal')))
    const router = await open()
    await type('Judul', 'Baru')
    await click('button', 'Keluar')
    await click('button', 'Buang')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await act(() => router.navigate(-1))
    await asked()
  })

  it('does not hold a logout without changes', async () => {
    server.use(http.post('*/api/auth/logout', () => new HttpResponse(null, { status: 204 })))
    await open()
    await click('button', 'Keluar')
    await screen.findByRole('heading', { name: 'Masuk' })
  })

  it('stays when it was typed while saving', async () => {
    let release = () => {}
    const waiting = new Promise<void>((resolve) => (release = resolve))
    server.use(
      http.patch('*/api/books/7', async ({ request }) => {
        const change = (await request.json()) as Partial<BookDetail>
        sent.push(change)
        await waiting
        return HttpResponse.json({ ...book, ...change })
      }),
    )
    const router = await open()
    await type('Judul', 'Dikirim')
    await save()
    await waitFor(() => expect(sent).toHaveLength(1))
    await type('Penerbit', 'Menyusul')
    release()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Simpan' }).getAttribute('aria-busy')).toBeNull(),
    )
    expect(router.state.location.pathname).toBe('/books/7/edit')
    expect(valueOf('Penerbit')).toBe('Menyusul')
    await save()
    await detail()
    expect(sent).toEqual([{ title: 'Dikirim' }, { publisher: 'Menyusul' }])
  })
})

describe('a book changed by someone else', () => {
  it('is loaded again before it can be edited', async () => {
    const client = createQueryClient()
    client.setQueryData(bookQuery(7).queryKey, BOOK)
    book = { ...BOOK, tags: ['sejarah', 'dari-B'] }
    await open(client)
    await userEvent.type(screen.getByRole('combobox', { name: 'Tag' }), 'dari-A{Enter}')
    await save()
    await detail()
    expect(sent).toEqual([{ tags: ['sejarah', 'dari-B', 'dari-A'] }])
  })

  it('offers a retry instead of old values when that fails', async () => {
    const client = createQueryClient()
    client.setQueryData(bookQuery(7).queryKey, BOOK)
    server.use(http.get('*/api/books/7', () => failure(400, 'bad_request'), { once: true }))
    const opened = open(client)
    await screen.findByText('Buku gagal dimuat')
    expect(screen.queryByLabelText('Judul')).toBeNull()
    await click('button', 'Coba lagi')
    await opened
  })

  it('keeps the form when loading it once more fails', async () => {
    const client = createQueryClient()
    await open(client)
    await type('Judul', 'Baru')
    server.use(http.get('*/api/books/7', () => failure(400, 'bad_request')))
    await act(() => client.refetchQueries({ queryKey: bookQuery(7).queryKey }))
    expect(valueOf('Judul')).toBe('Baru')
  })

  it('is not shown from the cache once it is deleted', async () => {
    const client = createQueryClient()
    server.use(http.patch('*/api/books/7', () => failure(404, 'not_found')))
    await open(client)
    await type('Judul', 'Baru')
    await save()
    await screen.findByText('Pesan not_found')
    expect(valueOf('Judul')).toBe('Baru')
    expect(client.getQueryState(bookQuery(7).queryKey)?.isInvalidated).toBe(true)
  })
})

describe('the suggestions', () => {
  it('start from the top again after Escape', async () => {
    await open()
    const field = screen.getByRole('combobox', { name: 'Tag' })
    await userEvent.type(field, 'ratna')
    await screen.findByRole('option', { name: 'Ratna Dewi' })
    await userEvent.keyboard('{ArrowDown}{Escape}{ArrowDown}')
    expect(
      within(screen.getByRole('listbox')).getByRole('option', { selected: true }).textContent,
    ).toBe('Ratna Dewi')
  })

  it('keep the active one in view', async () => {
    const seen: string[] = []
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      seen.push(this.textContent)
    })
    await open()
    await userEvent.type(screen.getByRole('combobox', { name: 'Tag' }), 'ratna')
    await screen.findByRole('option', { name: 'Ratna Dewi' })
    await userEvent.keyboard('{ArrowDown}{ArrowDown}')
    expect(seen).toEqual(['Ratna Dewi', 'Ratna Wulandari'])
    vi.restoreAllMocks()
  })
})

it('reads well when the server refuses one item of a list', async () => {
  const details = { fields: { tags: 'setiap isian berisi karakter yang tidak didukung' } }
  server.use(http.patch('*/api/books/7', () => failure(422, 'validation_failed', details)))
  await open()
  await userEvent.type(screen.getByRole('combobox', { name: 'Tag' }), 'aneh{Enter}')
  await save()
  await screen.findByText('Setiap isian berisi karakter yang tidak didukung.')
})

describe('the cover', () => {
  beforeEach(() => {
    URL.createObjectURL = () => 'blob:x'
    URL.revokeObjectURL = () => {}
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillRect() {},
      drawImage() {},
    } as never)
    // Blob milik jsdom tidak dikenali `fetch` milik Node.
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) =>
      done(new NodeBlob(['jpeg!'], { type: 'image/jpeg' }) as Blob),
    )
  })
  afterEach(() => void vi.restoreAllMocks())
  const choose = () =>
    userEvent.upload(
      screen.getByLabelText('Berkas sampul'),
      new File(['x'], 'a.png', { type: 'image/png' }),
    )

  it('is replaced on save, once', async () => {
    vi.stubGlobal('createImageBitmap', () => Promise.resolve({ width: 10, height: 15, close() {} }))
    let refuse = true
    server.use(
      http.patch('*/api/books/7', () =>
        refuse ? failure(400, 'bad_request') : HttpResponse.json(book),
      ),
    )
    await open()
    await choose()
    await screen.findByRole('button', { name: 'Sampul semula' })
    expect(sent).toEqual([])
    await type('Judul', 'Baru')
    await save()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Sampul semula' })).toBeNull())
    expect(valueOf('Judul')).toBe('Baru')
    refuse = false
    await save()
    await detail()
    // Percobaan kedua tidak mengirim sampul yang sudah tersimpan.
    expect(sent).toEqual([['image/jpeg', 5]])
  })

  it('cannot be left behind while it is being read', async () => {
    let finish: (image: object) => void = () => {}
    vi.stubGlobal('createImageBitmap', () => new Promise((resolve) => (finish = resolve)))
    const router = await open()
    await choose()
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Simpan' })
    expect(button.disabled).toBe(true)
    await act(() => router.navigate(-1))
    await click('button', 'Lanjut mengedit')
    await act(async () => finish({ width: 10, height: 15, close() {} }))
    await waitFor(() => expect(button.disabled).toBe(false))
    await save()
    await detail()
    expect(sent).toEqual([['image/jpeg', 5]])
  })

  it('explains a file that is not an image', async () => {
    vi.stubGlobal('createImageBitmap', () => Promise.reject(new Error('decode')))
    await open()
    await choose()
    await screen.findByText(/tidak bisa dibuka/)
    expect(screen.queryByRole('button', { name: 'Sampul semula' })).toBeNull()
  })
})

describe('fetch info', () => {
  it('fills only what is ticked, and only the form', async () => {
    await open()
    await click('button', 'Cari info buku')
    await click('button', /Peta Rempah Nusantara.*Ratna Wulandari · 2001/)
    expect(searches).toEqual(['{"title":"Peta Rempah","author":"Ratna Wulandari"}'])
    const box = (name: RegExp) => screen.getByRole('checkbox', { name })
    // Yang menimpa isian tidak dicentang; yang masih kosong ya.
    expect(box(/^Judul/).getAttribute('aria-checked')).toBe('false')
    expect(box(/^Tahun/).getAttribute('aria-checked')).toBe('false')
    expect(box(/^ISBN/).getAttribute('aria-checked')).toBe('true')
    screen.getByText('Mengganti: 1998')
    // Tidak ada di hasilnya, jadi tidak ditawarkan untuk dikosongkan.
    expect(screen.queryByRole('checkbox', { name: /Penerbit|Bahasa/ })).toBeNull()
    await userEvent.click(box(/^Tahun/))
    await userEvent.click(box(/^Deskripsi/))
    await click('button', 'Pakai 2 isian')
    await waitFor(() => expect(valueOf('Tahun terbit')).toBe('2001'))
    expect(valueOf('Judul')).toBe('Peta Rempah')
    expect(valueOf('Deskripsi')).toBe('')
    expect(sent).toEqual([])
    await save()
    await detail()
    expect(sent).toEqual([{ published_year: 2001, isbn: '9786020000001' }])
  })

  it('adds the suggested tags to those the book has', async () => {
    book = { ...BOOK, tags: ['sejarah'] }
    server.use(
      http.get('*/api/books/7/enrich', () =>
        HttpResponse.json({
          query: { isbn: null, title: 'x', author: null },
          candidates: [{ ...CANDIDATE, tags: ['Sejarah', 'Rempah'] }],
        }),
      ),
    )
    await open()
    await click('button', 'Cari info buku')
    await click('button', /Peta Rempah Nusantara/)
    const tags = screen.getByRole('checkbox', { name: /^Tag/ })
    expect(tags.getAttribute('aria-checked')).toBe('false')
    screen.getByText('Sekarang: sejarah')
    await userEvent.click(tags)
    await userEvent.click(screen.getByRole('checkbox', { name: /^ISBN/ }))
    await userEvent.click(screen.getByRole('checkbox', { name: /^Deskripsi/ }))
    await click('button', 'Pakai 1 isian')
    await save()
    await detail()
    expect(sent).toEqual([{ tags: ['sejarah', 'Rempah'] }])
  })

  it('can search for something else, and names what was searched', async () => {
    book = { ...BOOK, isbn: '9786020000001' }
    await open()
    await click('button', 'Cari info buku')
    const dialog = within(await screen.findByRole('dialog'))
    await dialog.findByText('Hasil untuk ISBN 9786020000001')
    const title = dialog.getByLabelText('Judul')
    await userEvent.clear(title)
    await userEvent.type(title, 'Kosong')
    await userEvent.clear(dialog.getByLabelText('Penulis'))
    await userEvent.click(dialog.getByRole('button', { name: 'Cari' }))
    await dialog.findByText(/Tidak ada hasil untuk judul “Kosong”\./)
    expect(searches.at(-1)).toBe('{"title":"Kosong","author":""}')
  })

  it('lets Enter replace a search that is still running', async () => {
    let release = () => {}
    const waiting = new Promise<void>((resolve) => (release = resolve))
    server.use(
      http.get(
        '*/api/books/7/enrich',
        async () => {
          await waiting
          return failure(502, 'upstream')
        },
        { once: true },
      ),
    )
    await open()
    await click('button', 'Cari info buku')
    const dialog = within(await screen.findByRole('dialog'))
    const title = dialog.getByLabelText('Judul')
    await userEvent.clear(title)
    await userEvent.type(title, 'Lain{Enter}')
    await dialog.findByText(/Hasil untuk judul “Lain”/)
    release()
  })

  it('offers a retry when the sources fail', async () => {
    server.use(http.get('*/api/books/7/enrich', () => failure(502, 'upstream'), { once: true }))
    await open()
    await click('button', 'Cari info buku')
    await screen.findByText(/Pencarian gagal/)
    await click('button', 'Coba lagi')
    await screen.findByRole('list', { name: 'Hasil pencarian' })
  })
})
