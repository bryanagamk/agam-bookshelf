import { QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { BookCover } from '@/components/BookCover'
import { currentUserQuery, type User } from '@/features/auth/current-user'
import { shownPercent, type Book } from '@/features/book/book'
import { server } from '@/mocks/node'
import { readParams, writeParams } from './catalog-params'
import { Component as CatalogPage } from './CatalogPage'

function book(id: number, change: Partial<Book> = {}): Book {
  return {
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
    cover_url: `/api/books/${id}/cover?v=1`,
    progress: null,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    ...change,
  }
}
const progress = (percentage: number, status: 'reading' | 'finished' = 'reading') => ({
  book_id: 1,
  page: 84,
  percentage,
  status,
  client_updated_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
})
const error = (status: number, code: string) =>
  HttpResponse.json({ error: { code, message: `Pesan ${code}` } }, { status })

/** Request daftar buku (tanpa milik kepala seri) yang diterima server, sebagai query string. */
let requests: string[] = []
let reachEnd: () => void = () => {}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  requests = []
  localStorage.clear()
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        reachEnd = () => callback([{ isIntersecting: true }])
      }
      observe() {}
      disconnect() {
        reachEnd = () => {}
      }
    },
  )
  serve(() => page([book(1), book(2)]))
  server.use(http.get('*/api/books/continue-reading', () => HttpResponse.json({ items: [] })))
})
afterEach(() => {
  vi.unstubAllGlobals()
  server.resetHandlers()
})
afterAll(() => server.close())

const page = (items: Book[], next: string | null = null) =>
  HttpResponse.json({ items, next_cursor: next })
function serve(answer: (search: URLSearchParams) => Response) {
  server.use(
    http.get('*/api/books', ({ request }) => {
      const search = new URL(request.url).searchParams
      const isList = search.get('limit') === '48'
      search.delete('limit')
      if (isList) requests.push(search.toString())
      return answer(search)
    }),
  )
}

function renderCatalog(path = '/', role: User['role'] = 'reader') {
  const queryClient = createQueryClient()
  queryClient.setDefaultOptions({ queries: { retry: false } })
  queryClient.setQueryData(currentUserQuery.queryKey, { id: 2, role } as User)
  const router = createMemoryRouter(
    [
      { path: '/', element: <CatalogPage /> },
      { path: '/books/:id', element: <h1>Detail</h1> },
    ],
    { initialEntries: [path] },
  )
  render(
    <QueryClientProvider client={queryClient}>
      <main id="main" tabIndex={-1}>
        <RouterProvider router={router} />
      </main>
    </QueryClientProvider>,
  )
  return router
}
const books = async () => within(await screen.findByRole('list', { name: 'Buku' }))
const searchBox = () => screen.findByRole('searchbox', { name: 'Cari buku' })

describe('search', () => {
  it('waits for a pause in typing, then updates the URL and asks once', async () => {
    const router = renderCatalog()
    await books()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const input = screen.getByRole('searchbox')
      for (const value of ['k', 'ko', 'kopi']) {
        fireEvent.change(input, { target: { value } })
        act(() => void vi.advanceTimersByTime(299))
      }
      expect(router.state.location.search).toBe('')
      act(() => void vi.advanceTimersByTime(1))
    } finally {
      vi.useRealTimers()
    }
    await waitFor(() => expect(requests).toEqual(['', 'q=kopi']))
    expect(router.state.location.search).toBe('?q=kopi')
    expect(router.state.historyAction).toBe('REPLACE')
  })

  it('restores search, filters and sort from the URL', async () => {
    renderCatalog('/?q=kopi&sort=title&tag=puisi&author=A&series=S')
    expect((await searchBox()).getAttribute('value')).toBe('kopi')
    await books()
    expect(new URLSearchParams(requests[0]).toString().split('&').sort()).toEqual([
      'author=A',
      'q=kopi',
      'series=S',
      'sort=title',
      'tag=puisi',
    ])
    const active = within(screen.getByRole('list', { name: 'Filter aktif' }))
    expect(active.getAllByRole('button', { name: /^Hapus filter/ })).toHaveLength(2)
    expect((await screen.findByRole('radio', { name: 'S' })).getAttribute('aria-checked')).toBe('true')
  })

  it('follows the URL when it changes elsewhere', async () => {
    const router = renderCatalog('/?q=kopi')
    await searchBox()
    await act(() => router.navigate('/?q=teh'))
    expect((await searchBox()).getAttribute('value')).toBe('teh')
  })

  it('offers all books when nothing matches', async () => {
    serve((search) => page(search.has('q') ? [] : [book(1)]))
    const router = renderCatalog('/?q=zzz')
    await screen.findByRole('heading', { name: 'Tidak ada buku yang cocok' })
    await userEvent.click(screen.getByRole('button', { name: 'Tampilkan semua buku' }))
    await books()
    expect(document.activeElement?.id).toBe('main')
    expect(router.state.location.search).toBe('')
    expect((await searchBox()).getAttribute('value')).toBe('')
  })
})

describe('filters without a match', () => {
  it('can be removed without losing the search', async () => {
    serve((search) => page(search.has('tag') ? [] : [book(1)]))
    const router = renderCatalog('/?q=kopi&tag=puisi')
    await screen.findByText('Tidak ada hasil untuk “kopi” dengan filter ini.')
    await userEvent.click(screen.getByRole('button', { name: 'Hapus filter' }))
    await books()
    expect(router.state.location.search).toBe('?q=kopi')
    expect(document.activeElement?.id).toBe('main')
  })
})

describe('"Lanjutkan membaca" that is slow', () => {
  const section = () => screen.queryByRole('region', { name: 'Lanjutkan membaca' })
  const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)))
  let answer: () => void
  beforeEach(() => {
    const held = new Promise<void>((resolve) => (answer = resolve))
    server.use(
      http.get('*/api/books/continue-reading', async () => {
        await held
        return HttpResponse.json({ items: [book(1, { progress: progress(42) })] })
      }),
    )
  })

  it('never pushes a visible catalog down; it shows up on the next visit', async () => {
    const router = renderCatalog()
    await books()
    expect(section()).toBeNull()
    act(() => answer())
    await wait(200)
    expect(section()).toBeNull()

    await act(() => router.navigate('/books/1'))
    await act(() => router.navigate('/'))
    await books()
    expect(section()).toBeTruthy()
  })

  it('starts the wait when the books arrive, however slow they are', async () => {
    let sendBooks = () => {}
    const held = new Promise<void>((resolve) => (sendBooks = resolve))
    server.use(
      http.get('*/api/books', async () => {
        await held
        return page([book(1)])
      }),
    )
    renderCatalog()
    await wait(1200)
    act(() => sendBooks())
    await wait(300)
    expect(screen.queryByRole('list', { name: 'Buku' })).toBeNull()
    act(() => answer())
    await books()
    expect(section()).toBeTruthy()
  })

  it('does not wait when going back to books that are already loaded', async () => {
    const router = renderCatalog()
    await books()
    await act(() => router.navigate('/books/1'))
    await act(() => router.navigate(-1))
    expect(screen.getByRole('list', { name: 'Buku' })).toBeTruthy()
    act(() => answer())
    await wait(200)
    expect(section()).toBeNull()
  })
})

describe('options', () => {
  it('filters by tag and removes the filter again', async () => {
    server.use(
      http.get('*/api/tags', () =>
        HttpResponse.json({ items: [{ id: 1, name: 'puisi', book_count: 3 }], next_cursor: null }),
      ),
    )
    const router = renderCatalog()
    await userEvent.click(await screen.findByRole('button', { name: 'Tampilan dan filter' }))
    await userEvent.click(await screen.findByRole('tab', { name: 'Tag' }))
    await userEvent.click(await screen.findByRole('checkbox', { name: /^puisi/ }))
    expect(router.state.location.search).toBe('?tag=puisi')
    await userEvent.keyboard('{Escape}')
    await screen.findByRole('button', { name: 'Tampilan dan filter, 1 filter aktif' })
    await userEvent.click(screen.getByRole('button', { name: /^Hapus filter/ }))
    expect(router.state.location.search).toBe('')
    expect(document.activeElement?.id).toBe('main')
  })

  it('starts with covers and remembers the list view', async () => {
    renderCatalog()
    expect((await books()).queryByText(/200 halaman/)).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Tampilan dan filter' }))
    await userEvent.click(await screen.findByRole('radio', { name: 'Daftar' }))
    expect((await books()).getAllByText(/200 halaman/)).toHaveLength(2)
    expect(localStorage.getItem('agam.catalog-view')).toBe('list')
  })

  it('sorts, and leaves the default sort out of the URL', async () => {
    const router = renderCatalog()
    await userEvent.click(await screen.findByRole('button', { name: 'Tampilan dan filter' }))
    expect(screen.queryByRole('radio', { name: 'Paling cocok' })).toBeNull()
    await userEvent.click(await screen.findByRole('radio', { name: 'Judul A–Z' }))
    expect(router.state.location.search).toBe('?sort=title')
    await userEvent.click(screen.getByRole('radio', { name: 'Terbaru' }))
    expect(router.state.location.search).toBe('')
  })

  const sorts = async () =>
    within(await screen.findByRole('radiogroup', { name: 'Urutkan' }))
      .getAllByRole('radio')
      .map((radio) => `${radio.textContent}${radio.getAttribute('aria-checked') === 'true' ? '*' : ''}`)

  it('sorts one series by number unless another order is chosen', async () => {
    const router = renderCatalog('/?series=S')
    await books()
    expect(requests).toEqual(['series=S&sort=series'])
    await userEvent.click(screen.getByRole('button', { name: /^Tampilan dan filter/ }))
    expect(await sorts()).toEqual(['Terbaru', 'Judul A–Z', 'Terakhir dibaca', 'Nomor seri*'])
    await userEvent.click(screen.getByRole('radio', { name: 'Terbaru' }))
    expect(router.state.location.search).toBe('?series=S&sort=newest')
    await waitFor(() => expect(requests.at(-1)).toBe('series=S&sort=newest'))
    expect(await sorts()).toContain('Terbaru*')
    await userEvent.click(screen.getByRole('radio', { name: 'Nomor seri' }))
    expect(router.state.location.search).toBe('?series=S')
  })

  it('keeps that order while searching in the series, and drops it with the series', async () => {
    const router = renderCatalog('/?q=kopi&series=S')
    await books()
    expect(requests).toEqual(['q=kopi&series=S&sort=series'])
    await userEvent.click(screen.getByRole('button', { name: /^Tampilan dan filter/ }))
    expect(await sorts()).toContain('Nomor seri*')
    await userEvent.click(screen.getByRole('radio', { name: 'Paling cocok' }))
    expect(router.state.location.search).toBe('?q=kopi&series=S&sort=relevance')
    await userEvent.click(screen.getByRole('radio', { name: 'Nomor seri' }))
    await userEvent.keyboard('{Escape}')
    await userEvent.click(await screen.findByRole('radio', { name: 'S' }))
    expect(router.state.location.search).toBe('?q=kopi')
    await waitFor(() => expect(requests.at(-1)).toBe('q=kopi'))
  })

  it('sorts all books by series on request', async () => {
    const router = renderCatalog('/')
    await userEvent.click(await screen.findByRole('button', { name: 'Tampilan dan filter' }))
    await userEvent.click(await screen.findByRole('radio', { name: 'Nomor seri' }))
    expect(router.state.location.search).toBe('?sort=series')
    await waitFor(() => expect(requests.at(-1)).toBe('sort=series'))
  })

  it('forgets an order that became the default when the search is cleared', async () => {
    const router = renderCatalog('/?q=kopi')
    await books()
    await userEvent.click(screen.getByRole('button', { name: 'Tampilan dan filter' }))
    await userEvent.click(await screen.findByRole('radio', { name: 'Terbaru' }))
    expect(router.state.location.search).toBe('?q=kopi&sort=newest')
    await userEvent.keyboard('{Escape}')
    await userEvent.clear(await searchBox())
    await waitFor(() => expect(router.state.location.search).toBe(''))
  })

  it('drops "Paling cocok" from the URL together with the search', async () => {
    const router = renderCatalog('/?q=kopi&series=S&sort=relevance')
    await books()
    await userEvent.clear(await searchBox())
    await waitFor(() => expect(router.state.location.search).toBe('?series=S'))
  })

  it('starts every series that is opened with its numbers', async () => {
    server.use(
      http.get('*/api/series', () =>
        HttpResponse.json({
          items: ['S', 'T'].map((name, id) => ({ id, name, book_count: 2 })),
          next_cursor: null,
        }),
      ),
    )
    const router = renderCatalog('/?sort=title')
    await books()
    await userEvent.click(await screen.findByRole('radio', { name: 'S 2 buku' }))
    expect(router.state.location.search).toBe('?series=S')
    await waitFor(() => expect(requests.at(-1)).toBe('series=S&sort=series'))

    await userEvent.click(screen.getByRole('button', { name: 'Tampilan dan filter' }))
    expect(within(await screen.findByRole('dialog')).queryByRole('tab', { name: 'Seri' })).toBeNull()
    await userEvent.click(screen.getByRole('radio', { name: 'Judul A–Z' }))
    await userEvent.click(screen.getByRole('button', { name: '4 bintang ke atas' }))
    expect(router.state.location.search).toBe('?series=S&sort=title&min_rating=4')
    await userEvent.keyboard('{Escape}')
    await userEvent.click(await screen.findByRole('radio', { name: 'T 2 buku' }))
    expect(router.state.location.search).toBe('?min_rating=4&series=T')
    await act(() => router.navigate(-1))
    await userEvent.click(screen.getByRole('button', { name: /^Tampilan dan filter/ }))
    expect(await sorts()).toContain('Judul A–Z*')
    await userEvent.keyboard('{Escape}')
    await userEvent.type(await searchBox(), 'kopi')
    await waitFor(() => expect(requests.at(-1)).toContain('q=kopi'))
    expect(new URLSearchParams(router.state.location.search).get('sort')).toBe('title')
  })
})

describe('active filters', () => {
  it('are removed one by one or all at once', async () => {
    const router = renderCatalog('/?q=kopi&language=en&language=und&tag=puisi&series=S')
    await books()
    const active = within(screen.getByRole('list', { name: 'Filter aktif' }))
    expect(active.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Hapus filterBahasa: Inggris',
      'Hapus filterBahasa: Tidak diketahui',
      'Hapus filterTag: puisi',
      'Hapus semua filter',
    ])
    await userEvent.click(active.getByRole('button', { name: /Inggris/ }))
    expect(router.state.location.search).toBe('?q=kopi&language=und&tag=puisi&series=S')
    // Seri ada di barisnya sendiri, jadi tidak ikut terhapus dari sini.
    await userEvent.click(active.getByRole('button', { name: 'Hapus semua filter' }))
    expect(router.state.location.search).toBe('?q=kopi&series=S')
    expect(document.activeElement?.id).toBe('main')
  })
})

describe('filter panel', () => {
  type Values = [name: string, count: number][]
  let values: Record<'languages' | 'tags' | 'authors' | 'publishers' | 'series', Values>
  beforeEach(() => {
    values = {
      languages: [
        ['id', 30],
        ['en', 5],
        ['und', 1],
      ],
      tags: Array.from({ length: 30 }, (_, index) => [`tag ${index}`, 30 - index]),
      authors: [['Ratna', 2]],
      publishers: [],
      series: [['Pesisir', 2]],
    }
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(width >= 80rem)',
      addEventListener() {},
      removeEventListener() {},
    }))
    server.use(
      ...Object.entries(values).map(([name]) =>
        http.get(`*/api/${name}`, ({ request }) => {
          const search = new URL(request.url).searchParams
          expect(search.get('sort')).toBe('book_count')
          const items = values[name as keyof typeof values]
            .map(([name, book_count]) => ({ name, book_count }))
            .filter((item) => item.name.startsWith(search.get('q') ?? ''))
          return HttpResponse.json({ items, next_cursor: null })
        }),
      ),
    )
  })
  const group = async (name: string) => within(await screen.findByRole('region', { name }))
  const box = (name: string) => screen.getByRole('checkbox', { name })
  const isOn = (name: string) => box(name).getAttribute('aria-checked') === 'true'

  it('shows the most used values per group and hides a group without values', async () => {
    renderCatalog()
    const languages = await group('Bahasa')
    expect(languages.getAllByRole('checkbox')).toHaveLength(3)
    expect(box('Indonesia 30 buku') && box('Tidak diketahui 1 buku')).toBeTruthy()
    expect((await group('Tag')).getAllByRole('checkbox')).toHaveLength(6)
    await group('Penulis')
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Penerbit' })).toBeNull())
    const panel = within(screen.getByRole('complementary', { name: 'Filter' }))
    expect(panel.getAllByRole('heading').map((heading) => heading.textContent)).toEqual([
      'Seri',
      'Rating',
      'Bahasa',
      'Tag',
      'Penulis',
    ])
  })

  it('combines several values and clears a group', async () => {
    const router = renderCatalog()
    await group('Bahasa')
    await userEvent.click(box('Indonesia 30 buku'))
    await userEvent.click(screen.getByText('Inggris'))
    await userEvent.click((await group('Penulis')).getByRole('checkbox'))
    expect(router.state.location.search).toBe('?language=id&language=en&author=Ratna')
    await waitFor(() => expect(requests.at(-1)).toBe('language=id&language=en&author=Ratna'))
    await userEvent.click(box('Indonesia 30 buku'))
    expect(router.state.location.search).toBe('?language=en&author=Ratna')
    await userEvent.click(screen.getByRole('button', { name: 'Hapus filter bahasa' }))
    expect(router.state.location.search).toBe('?author=Ratna')
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Bahasa' }))
  })

  it('keeps chosen values in sight, also after they are unticked', async () => {
    const router = renderCatalog('/?tag=tag+20&tag=hilang')
    const tags = await group('Tag')
    expect(tags.getAllByRole('checkbox')).toHaveLength(8)
    expect(isOn('tag 20 10 buku') && isOn('hilang')).toBe(true)
    await userEvent.click(box('tag 20 10 buku'))
    expect(router.state.location.search).toBe('?tag=hilang')
    expect(isOn('tag 20 10 buku')).toBe(false)
    expect(document.activeElement).toBe(box('tag 20 10 buku'))
  })

  it('shows and searches all values', async () => {
    renderCatalog()
    const tags = await group('Tag')
    expect(tags.queryByRole('searchbox')).toBeNull()
    await userEvent.click(tags.getByRole('button', { name: 'Lihat semua tag' }))
    expect(tags.getAllByRole('checkbox')).toHaveLength(30)
    await userEvent.type(tags.getByRole('searchbox', { name: 'Cari tag' }), 'tag 2')
    await waitFor(() => expect(tags.getAllByRole('checkbox')).toHaveLength(11))
    await userEvent.click(tags.getByRole('button', { name: 'Lebih sedikit tag' }))
    await waitFor(() => expect(tags.getAllByRole('checkbox')).toHaveLength(6))
  })

  it('never searches languages, which the server knows by code only', async () => {
    values.languages = Array.from({ length: 20 }, (_, index) => [`x${index}`, 1])
    renderCatalog()
    const languages = await group('Bahasa')
    await userEvent.click(languages.getByRole('button', { name: 'Lihat semua bahasa' }))
    expect(languages.getAllByRole('checkbox')).toHaveLength(20)
    expect(languages.queryByRole('searchbox')).toBeNull()
  })

  it('stops at as many values as the server accepts', async () => {
    renderCatalog(`/?${Array.from({ length: 20 }, (_, index) => `tag=tag+${index + 6}`).join('&')}`)
    const tags = await group('Tag')
    tags.getByText('Paling banyak 20 pilihan.')
    expect(tags.getByRole<HTMLButtonElement>('checkbox', { name: /^tag 0 / }).disabled).toBe(true)
    await userEvent.click(tags.getByRole('checkbox', { name: /^tag 6 / }))
    expect(tags.getByRole<HTMLButtonElement>('checkbox', { name: /^tag 0 / }).disabled).toBe(false)
  })

  it('stays when nothing matches, and does not break the catalog when it fails', async () => {
    server.use(http.get('*/api/tags', () => error(500, 'internal_error')))
    serve((search) => page(search.has('language') ? [] : [book(1)]))
    renderCatalog()
    await books()
    const tags = await group('Tag')
    await tags.findByRole('alert')
    await userEvent.click(box('Inggris 5 buku'))
    await screen.findByRole('heading', { name: 'Tidak ada buku yang cocok' })
    expect(isOn('Inggris 5 buku')).toBe(true)
    server.use(
      http.get('*/api/tags', () =>
        HttpResponse.json({ items: [{ id: 1, name: 'puisi', book_count: 3 }], next_cursor: null }),
      ),
    )
    await userEvent.click(tags.getByRole('button', { name: 'Coba lagi' }))
    await tags.findByRole('checkbox', { name: 'puisi 3 buku' })
  })

  it('filters by the lowest average rating, one at a time', async () => {
    const router = renderCatalog('/?language=id')
    const ratings = await group('Rating')
    const four = ratings.getByRole('button', { name: '4 bintang ke atas' })
    await userEvent.click(four)
    expect(four.getAttribute('aria-pressed')).toBe('true')
    expect(router.state.location.search).toBe('?language=id&min_rating=4')
    await waitFor(() => expect(requests.at(-1)).toBe('min_rating=4&language=id'))
    screen.getByRole('button', { name: /Rating: 4 ke atas$/ })
    await userEvent.click(ratings.getByRole('button', { name: '3 bintang ke atas' }))
    expect(router.state.location.search).toBe('?min_rating=3&language=id')
    expect(four.getAttribute('aria-pressed')).toBe('false')
    await userEvent.click(ratings.getByRole('button', { name: '3 bintang ke atas' }))
    expect(router.state.location.search).toBe('?language=id')
    await userEvent.click(four)
    await userEvent.click(screen.getByRole('button', { name: 'Hapus filter rating' }))
    expect(router.state.location.search).toBe('?language=id')
  })

  it('leaves the options without filters', async () => {
    renderCatalog('/?tag=novel')
    await books()
    await userEvent.click(screen.getByRole('button', { name: 'Tampilan dan urutan' }))
    const options = within(await screen.findByRole('dialog', { name: 'Tampilan dan urutan' }))
    expect(options.getAllByRole('heading').map((heading) => heading.textContent)).toEqual([
      'Tampilan',
      'Urutkan',
    ])
  })

  it('opens and closes a series, without the row of the phone', async () => {
    const router = renderCatalog('/?tag=novel')
    const card = await group('Seri')
    expect(screen.queryByRole('radio')).toBeNull()
    const value = card.getByRole('button', { name: 'Pesisir 2 buku' })
    await userEvent.click(value)
    expect(router.state.location.search).toBe('?tag=novel&series=Pesisir')
    expect(value.getAttribute('aria-pressed')).toBe('true')
    await screen.findByRole('heading', { name: 'Pesisir' })
    await userEvent.click(card.getByRole('button', { name: 'Hapus filter seri' }))
    expect(router.state.location.search).toBe('?tag=novel')
    expect(screen.queryByRole('heading', { name: 'Pesisir' })).toBeNull()
  })

  it('has no card without series', async () => {
    values.series = []
    renderCatalog()
    await group('Rating')
    expect(screen.queryByText('Seri')).toBeNull()
  })
})

describe('next pages', () => {
  it('adds them at the end of the list, without duplicates', async () => {
    serve((search) =>
      search.has('cursor') ? page([book(2), book(3)]) : page([book(1), book(2)], 'c2'),
    )
    renderCatalog()
    expect((await books()).getAllByRole('listitem')).toHaveLength(2)
    act(() => reachEnd())
    await waitFor(async () => expect((await books()).getAllByRole('listitem')).toHaveLength(3))
    act(() => reachEnd())
    expect(requests).toEqual(['', 'cursor=c2'])
  })

  it('keeps the books and offers a retry when one fails', async () => {
    let fail = true
    serve((search) => {
      if (!search.has('cursor')) return page([book(1)], 'c2')
      return fail ? error(500, 'internal_error') : page([book(2)])
    })
    renderCatalog()
    await books()
    act(() => reachEnd())
    await screen.findByText(/Buku berikutnya gagal dimuat/)
    expect((await books()).getAllByRole('listitem')).toHaveLength(1)
    fail = false
    await userEvent.click(screen.getByRole('button', { name: 'Coba lagi' }))
    await waitFor(async () => expect((await books()).getAllByRole('listitem')).toHaveLength(2))
  })

  it('starts again from the first page when the server rejects the cursor', async () => {
    let first = 0
    serve((search) => {
      if (search.get('cursor') === 'lama') return error(400, 'bad_request')
      if (search.has('cursor')) return page([book(2)])
      first += 1
      return page([book(1)], first === 1 ? 'lama' : 'baru')
    })
    renderCatalog()
    await books()
    act(() => reachEnd())
    await waitFor(() => expect(requests).toEqual(['', 'cursor=lama', '']))
    await waitFor(() => expect(screen.queryByText(/gagal dimuat/)).toBeNull())
    act(() => reachEnd())
    await waitFor(async () => expect((await books()).getAllByRole('listitem')).toHaveLength(2))
  })
})

describe('a cursor that is always rejected', () => {
  it('stops after one automatic restart', async () => {
    serve((search) => (search.has('cursor') ? error(400, 'bad_request') : page([book(1)], 'c')))
    renderCatalog()
    await books()
    act(() => reachEnd())
    await waitFor(() => expect(requests).toEqual(['', 'cursor=c', '']))
    await waitFor(() => expect(screen.queryByText(/gagal dimuat/)).toBeNull())
    act(() => reachEnd())
    await screen.findByText(/Buku berikutnya gagal dimuat/)
    expect(requests).toEqual(['', 'cursor=c', '', 'cursor=c'])
  })
})

describe('states', () => {
  it('shows an empty library without controls that do nothing', async () => {
    serve(() => page([]))
    renderCatalog('/', 'admin')
    await screen.findByRole('heading', { name: 'Perpustakaan masih kosong' })
    expect(screen.getByRole('link', { name: 'Unggah buku' })).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('searchbox')).toBeNull())
  })

  it('does not offer upload to a reader', async () => {
    serve(() => page([]))
    renderCatalog()
    await screen.findByRole('heading', { name: 'Perpustakaan masih kosong' })
    expect(screen.queryByRole('link', { name: 'Unggah buku' })).toBeNull()
  })

  it('retries when the catalog fails', async () => {
    serve(() => error(500, 'internal_error'))
    renderCatalog()
    await screen.findByRole('heading', { name: 'Buku gagal dimuat' })
    serve(() => page([book(1)]))
    await userEvent.click(screen.getByRole('button', { name: 'Coba lagi' }))
    await books()
  })

  it('shows the catalog even if "Lanjutkan membaca" fails', async () => {
    server.use(http.get('*/api/books/continue-reading', () => error(500, 'internal_error')))
    renderCatalog()
    await books()
    expect(screen.queryByText('Lanjutkan membaca')).toBeNull()
  })
})

describe('progress', () => {
  it('links "Lanjutkan membaca" to the reader and hides it while searching', async () => {
    server.use(
      http.get('*/api/books/continue-reading', () =>
        HttpResponse.json({ items: [book(1, { progress: progress(42) })] }),
      ),
    )
    const router = renderCatalog()
    const section = within(await screen.findByRole('region', { name: 'Lanjutkan membaca' }))
    expect(section.getByRole('link').getAttribute('href')).toBe('/read/1')
    expect(section.getByText('42%')).toBeTruthy()
    await act(() => router.navigate('/?q=buku'))
    expect(screen.queryByRole('region', { name: 'Lanjutkan membaca' })).toBeNull()
  })

  it('marks finished and started books', async () => {
    serve(() =>
      page([book(1, { progress: progress(100, 'finished') }), book(2, { progress: progress(30) })]),
    )
    renderCatalog()
    const list = await books()
    expect(list.getByText('Selesai dibaca')).toBeTruthy()
    expect(list.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('30')
  })

  it('marks private books, as covers, as a list, and in "Lanjutkan membaca"', async () => {
    const mine = [book(1, { is_private: true, progress: progress(30) }), book(2)]
    serve(() => page(mine))
    server.use(
      http.get('*/api/books/continue-reading', () =>
        HttpResponse.json({ items: [mine[0], book(3, { is_private: true, progress: progress(5) })] }),
      ),
    )
    renderCatalog()
    const marked = async () =>
      (await books()).getAllByRole('listitem').map((item) => /Privat/.test(item.textContent))
    expect(await marked()).toEqual([true, false])
    const section = within(await screen.findByRole('region', { name: 'Lanjutkan membaca' }))
    expect(section.getAllByText('Privat')).toHaveLength(2)
    await userEvent.click(screen.getByRole('button', { name: 'Tampilan dan filter' }))
    await userEvent.click(await screen.findByRole('radio', { name: 'Daftar' }))
    expect(await marked()).toEqual([true, false])
  })

  it.each([
    [0, 'reading', 1],
    [99.8, 'reading', 99],
    [41.6, 'reading', 42],
    [100, 'finished', 100],
  ])('shows %s%% (%s) as %s%%', (percentage, status, shown) => {
    expect(shownPercent({ percentage, status })).toBe(shown)
  })
})

describe('covers', () => {
  it('loads lazily and falls back to a cover with the title', () => {
    const { container } = render(<BookCover book={book(1)} />)
    const image = container.querySelector('img')!
    expect(image.getAttribute('loading')).toBe('lazy')
    fireEvent.error(image)
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByText('Buku 1')).toBeTruthy()
  })

  it('has a substitute for books without cover or author', () => {
    render(<BookCover book={book(3, { cover_url: null, authors: [] })} />)
    expect(screen.getByText('Buku 3')).toBeTruthy()
  })
})

describe('parameters', () => {
  it.each([
    ['sort=asal', {}],
    ['sort=relevance', {}],
    ['sort=series', { sort: 'series' }],
    ['series=S', { series: 'S' }],
    ['q=%20%20&tag=', {}],
    ['q=a&sort=relevance', { q: 'a', sort: 'relevance' }],
    [`tag=${'x'.repeat(51)}&author=${'x'.repeat(201)}&series=${'x'.repeat(201)}`, {}],
    [`tag=${'😀'.repeat(50)}`, { tag: ['😀'.repeat(50)] }],
    ['tag=a%2Cb&tag=c&tag=&tag=c', { tag: ['a,b', 'c'] }],
    [`tag=a&tag=${'x'.repeat(51)}`, { tag: ['a'] }],
    ['min_rating=4', { min_rating: 4 }],
    ['min_rating=0', {}],
    ['min_rating=4.5', {}],
    ['min_rating=x', {}],
    ['language=en&publisher=A&series=S&series=T', { language: ['en'], publisher: ['A'], series: 'S' }],
    [
      Array.from({ length: 25 }, (_, index) => `author=${index}`).join('&'),
      { author: Array.from({ length: 20 }, (_, index) => String(index)) },
    ],
    [`q=${'x'.repeat(300)}`, { q: 'x'.repeat(200) }],
  ])('reads %s', (search, expected) => {
    expect(readParams(new URLSearchParams(search))).toEqual(expected)
  })

  it('writes only what is set', () => {
    expect(
      writeParams({ q: 'a b', tag: undefined, author: ['C&D', 'E'], series: 'S' }).toString(),
    ).toBe('q=a+b&author=C%26D&author=E&series=S')
  })
})
