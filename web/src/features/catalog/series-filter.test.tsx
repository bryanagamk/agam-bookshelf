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
import { server } from '@/mocks/node'
import type { CatalogParams } from './catalog-params'
import { Component as CatalogPage } from './CatalogPage'
import { seriesProgress } from './series-progress'
import { useCatalogParams } from './use-catalog-params'

type Status = 'unread' | 'reading' | 'finished'
/** `day`: kapan terakhir dibuka. */
function book(id: number, number: number | null, status?: Status, day = 1): Book {
  const time = `2026-12-${String(day).padStart(2, '0')}T08:00:00Z`
  return {
    id,
    title: `Judul ${id}`,
    authors: ['Arga Wicaksana'],
    tags: [],
    series: 'Juru Peta',
    series_index: number,
    language: 'id',
    published_year: 2024,
    page_count: 200,
    download_allowed: false,
    is_private: false,
    cover_url: null,
    progress: status
      ? {
          book_id: id,
          page: 1,
          percentage: status === 'finished' ? 100 : 40,
          status,
          client_updated_at: time,
          updated_at: time,
        }
      : null,
    created_at: time,
    updated_at: time,
  }
}

describe('the button of a series', () => {
  it.each<[string, Book[], number, string | undefined]>([
    ['nothing opened yet', [book(1, 1), book(2, 2)], 0, 'Mulai 1'],
    ['the next one', [book(1, 1, 'finished'), book(2, 2)], 1, 'Mulai 2'],
    ['one being read', [book(1, 1, 'finished'), book(2, 2, 'reading'), book(3, 3)], 1, 'Lanjutkan 2'],
    ['one being read, after a skipped one', [book(1, 1), book(2, 2, 'reading')], 0, 'Lanjutkan 2'],
    [
      'the last opened of several',
      [book(1, 1, 'reading', 3), book(2, 2, 'reading', 9), book(3, 3, 'reading', 5)],
      0,
      'Lanjutkan 2',
    ],
    ['a gap', [book(1, 1, 'finished'), book(2, 2), book(3, 3, 'finished')], 2, 'Mulai 2'],
    ['marked as unread again', [book(1, 1, 'unread'), book(2, 2)], 0, 'Mulai 1'],
    ['a fraction', [book(1, 1, 'finished'), book(2, 1.5), book(3, 2)], 1, 'Mulai 2'],
    ['only one without a number is left', [book(1, 1, 'finished'), book(2, null)], 1, 'Mulai 2'],
    ['all finished', [book(1, 1, 'finished'), book(2, null, 'finished')], 2, undefined],
  ])('%s', (_, books, finished, action) => {
    const { next, ...counts } = seriesProgress(books)
    expect(counts).toEqual({ total: books.length, finished })
    expect(next && `${next.action} ${next.book.id}`).toBe(action)
  })
})

type Names = [name: string, count: number][]
let series: Names
let inSeries: Book[]
let requests: URLSearchParams[]

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  localStorage.clear()
  requests = []
  series = [
    ['Juru Peta', 2],
    ['Gang Kenanga', 1],
  ]
  inSeries = [book(1, 1, 'finished'), book(2, 2)]
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  server.use(
    http.get('*/api/books/continue-reading', () => HttpResponse.json({ items: [] })),
    http.get('*/api/books', ({ request }) => {
      const search = new URL(request.url).searchParams
      requests.push(search)
      return HttpResponse.json({ items: inSeries, next_cursor: null })
    }),
    http.get('*/api/series', ({ request }) => {
      const q = new URL(request.url).searchParams.get('q') ?? ''
      const items = series
        .filter(([name]) => name.startsWith(q))
        .map(([name, book_count]) => ({ name, book_count }))
      return HttpResponse.json({ items, next_cursor: null })
    }),
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
  server.resetHandlers()
})
afterAll(() => server.close())

const fail = () =>
  HttpResponse.json({ error: { code: 'internal_error', message: 'Gagal' } }, { status: 500 })

function open(path = '/', element = <CatalogPage />) {
  const client = createQueryClient()
  const { queries } = client.getDefaultOptions()
  client.setDefaultOptions({ queries: { ...queries, retry: false } })
  client.setQueryData(currentUserQuery.queryKey, { id: 2, role: 'reader' } as User)
  const router = createMemoryRouter([{ path: '/', element }], { initialEntries: [path] })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}
const row = async () => within(await screen.findByRole('radiogroup', { name: 'Seri' }))
const chips = async () => (await row()).getAllByRole('radio').map((chip) => chip.textContent)
const chip = async (name: string) => (await row()).findByRole('radio', { name })
const isOn = (element: HTMLElement) => element.getAttribute('aria-checked') === 'true'

describe('more series than one request brings', () => {
  let asked: (string | null)[]
  beforeEach(() => {
    asked = []
    const all = Array.from({ length: 60 }, (_, index) => ({
      name: `Seri ${index + 1}`,
      book_count: 60 - index,
    }))
    server.use(
      http.get('*/api/series', ({ request }) => {
        const search = new URL(request.url).searchParams
        const start = Number(search.get('cursor') ?? 0)
        const end = start + Number(search.get('limit'))
        asked.push(search.get('limit'))
        const next_cursor = end < all.length ? String(end) : null
        return HttpResponse.json({ items: all.slice(start, end), next_cursor })
      }),
    )
  })

  it('shows the chosen one, however few books it has', async () => {
    open('/?series=Seri+55')
    expect(isOn(await chip('Seri 55'))).toBe(true)
    expect(await chips()).toHaveLength(13)
    await screen.findByRole('heading', { name: 'Seri 55' })
    expect(asked).toEqual(['24'])
    await userEvent.click(screen.getByRole('button', { name: 'Lihat semua seri' }))
    const picker = within(await screen.findByRole('dialog', { name: 'Semua seri' }))
    const chosen = await picker.findByRole('button', { name: 'Seri 55' })
    expect(chosen.getAttribute('aria-pressed')).toBe('true')
    expect(picker.getByRole('searchbox', { name: 'Cari seri' })).toBeTruthy()
  })
})

describe('the row of series', () => {
  it('opens a series by number and lets go of it again, with the focus in place', async () => {
    const router = open('/?tag=novel')
    expect(await chips()).toEqual(['Juru Peta 2 buku', 'Gang Kenanga 1 buku'])
    await userEvent.click(await chip('Juru Peta 2 buku'))
    expect(router.state.location.search).toBe('?tag=novel&series=Juru+Peta')
    await waitFor(() => expect(requests.at(-1)!.get('sort')).toBe('series'))
    expect(isOn(await chip('Juru Peta 2 buku'))).toBe(true)
    await userEvent.click(await chip('Juru Peta 2 buku'))
    expect(router.state.location.search).toBe('?tag=novel')
    expect(isOn(await chip('Juru Peta 2 buku'))).toBe(false)
    expect(document.activeElement).toBe(await chip('Juru Peta 2 buku'))
  })

  it('can be used with the keyboard', async () => {
    const router = open()
    ;(await chip('Juru Peta 2 buku')).focus()
    await userEvent.keyboard('{ArrowRight}')
    expect(document.activeElement).toBe(await chip('Gang Kenanga 1 buku'))
    await userEvent.keyboard('{Enter}')
    expect(router.state.location.search).toBe('?series=Gang+Kenanga')
  })

  it('is not there without series', async () => {
    series = []
    open()
    await screen.findByRole('list', { name: 'Buku' })
    expect(screen.queryByText('Seri')).toBeNull()
    expect(screen.queryByText('Memuat seri…')).toBeNull()
  })

  it('shows the most used ones, and all of them on request', async () => {
    series = Array.from({ length: 40 }, (_, index) => [`Seri ${index}`, 50 - index])
    const router = open()
    expect(await chips()).toHaveLength(12)
    await userEvent.click(screen.getByRole('button', { name: 'Lihat semua seri' }))
    const all = within(await screen.findByRole('dialog', { name: 'Semua seri' }))
    await userEvent.type(await all.findByRole('searchbox', { name: 'Cari seri' }), 'Seri 33')
    await waitFor(() => expect(all.getAllByRole('button', { name: /^Seri/ })).toHaveLength(1))
    await userEvent.click(all.getByRole('button', { name: 'Seri 33 17 buku' }))
    expect(router.state.location.search).toBe('?series=Seri+33')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // Tidak termasuk yang teratas, jadi ditaruh di depan, juga setelah dilepas.
    expect((await chips())[0]).toBe('Seri 33 17 buku')
    await userEvent.click(await chip('Seri 33 17 buku'))
    expect(router.state.location.search).toBe('')
    expect(await chips()).toHaveLength(13)
  })

  it('gives way to the books on the device without internet', async () => {
    open()
    await row()
    act(() => onlineManager.setOnline(false))
    await waitFor(() => expect(screen.queryByText('Seri')).toBeNull())
  })

  it('says that it failed, and still lets go of the chosen series', async () => {
    server.use(http.get('*/api/series', fail))
    const router = open('/?series=Juru+Peta')
    await screen.findByText('Seri gagal dimuat.')
    await userEvent.click(await chip('Juru Peta'))
    expect(router.state.location.search).toBe('')
    server.resetHandlers(
      http.get('*/api/series', () =>
        HttpResponse.json({ items: [{ name: 'Pulih', book_count: 3 }], next_cursor: null }),
      ),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Coba lagi' }))
    await chip('Pulih 3 buku')
  })

  it('adds nothing when the books themselves fail', async () => {
    server.use(http.get('*/api/series', fail), http.get('*/api/books', fail))
    open('/?series=Juru+Peta')
    await screen.findByRole('heading', { name: 'Buku gagal dimuat' })
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Coba lagi' })).toHaveLength(1))
    screen.getByRole('heading', { name: 'Juru Peta' })
  })
})

describe('the heading of the chosen series', () => {
  const link = () => screen.findByRole('link', { name: /^(Mulai|Lanjutkan)/ })

  it('counts the whole series, whatever else filters the books', async () => {
    server.use(
      http.get('*/api/books', ({ request }) => {
        const search = new URL(request.url).searchParams
        const items = search.has('q') ? inSeries.slice(0, 1) : inSeries
        return HttpResponse.json({ items, next_cursor: null })
      }),
    )
    open('/?series=Juru+Peta&q=satu&tag=novel&sort=title')
    await screen.findByText('1 dari 2 buku selesai')
    expect((await link()).textContent).toBe('Mulai #2: Judul 2')
    expect((await link()).getAttribute('href')).toBe('/read/2')
    expect(screen.getAllByRole('listitem').filter((item) => /Judul/.test(item.textContent))).toHaveLength(1)
  })

  it('has no number before the last page of a long series is there', async () => {
    let send = () => {}
    const held = new Promise<void>((resolve) => (send = resolve))
    server.use(
      http.get('*/api/books', async ({ request }) => {
        const search = new URL(request.url).searchParams
        if (search.get('limit') !== '100') return HttpResponse.json({ items: [], next_cursor: null })
        if (!search.has('cursor'))
          return HttpResponse.json({ items: [book(1, 1, 'finished')], next_cursor: 'c2' })
        await held
        return HttpResponse.json({ items: [book(2, 2, 'reading')], next_cursor: null })
      }),
    )
    open('/?series=Juru+Peta')
    await screen.findByRole('heading', { name: 'Juru Peta' })
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
    expect(screen.queryByText(/selesai/)).toBeNull()
    expect(screen.queryByRole('link', { name: /^(Mulai|Lanjutkan)/ })).toBeNull()
    act(() => send())
    await screen.findByText('1 dari 2 buku selesai')
    expect((await link()).textContent).toBe('Lanjutkan #2: Judul 2')
  })

  it('writes fractions with a comma, and nothing for a book without a number', async () => {
    inSeries = [book(1, 1.5), book(2, null)]
    open('/?series=Juru+Peta')
    expect((await link()).textContent).toBe('Mulai #1,5: Judul 1')
    const books = within(screen.getByRole('list', { name: 'Buku' }))
    books.getByText('#1,5 Judul 1')
    expect(books.getAllByText('Judul 2')).toHaveLength(2) // juga di sampul penggantinya
    expect(books.getAllByText(/#/)).toHaveLength(1)
  })

  it('has no button when everything is finished', async () => {
    inSeries = [book(1, 1, 'finished')]
    open('/?series=Juru+Peta')
    await screen.findByText('1 dari 1 buku selesai')
    expect(screen.queryByRole('link', { name: /^(Mulai|Lanjutkan)/ })).toBeNull()
  })

  it('claims nothing about a series without visible books', async () => {
    inSeries = []
    open('/?series=Tidak+Ada')
    await screen.findByRole('heading', { name: 'Tidak ada buku yang cocok' })
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Tidak Ada' })).toBeNull())
    expect(screen.queryByText(/selesai/)).toBeNull()
  })

  it('offers a retry when only its own request fails', async () => {
    let broken = true
    server.use(
      http.get('*/api/books', ({ request }) =>
        broken && new URL(request.url).searchParams.get('limit') === '100'
          ? fail()
          : HttpResponse.json({ items: inSeries, next_cursor: null }),
      ),
    )
    open('/?series=Juru+Peta')
    await screen.findByText('Progres seri gagal dimuat.')
    broken = false
    await userEvent.click(screen.getByRole('button', { name: 'Coba lagi' }))
    await screen.findByText('1 dari 2 buku selesai')
  })
})

it('keeps both of two changes that come before the page is rendered again', async () => {
  let change: (change: Partial<CatalogParams>, options?: { replace: boolean }) => void = () => {}
  function Probe() {
    change = useCatalogParams()[1]
    return null
  }
  const router = open('/?tag=novel', <Probe />)
  const stale = change
  await act(async () => {
    stale({ q: 'kopi' }, { replace: true })
    await Promise.resolve()
    stale({ series: 'S' })
  })
  expect(Object.fromEntries(new URLSearchParams(router.state.location.search))).toEqual({
    q: 'kopi',
    tag: 'novel',
    series: 'S',
  })
  await act(async () => {
    stale({ series: undefined })
    await Promise.resolve()
    stale({ q: '' }, { replace: true })
  })
  expect(router.state.location.search).toBe('?tag=novel')
})

it('starts from where the back button went, also before that is rendered', async () => {
  let change: (change: Partial<CatalogParams>) => void = () => {}
  function Probe() {
    change = useCatalogParams()[1]
    return null
  }
  const router = open('/?tag=novel', <Probe />)
  await act(async () => change({ series: 'S' }))
  expect(router.state.location.search).toBe('?tag=novel&series=S')
  const stale = change
  await act(async () => {
    await router.navigate(-1)
    stale({ min_rating: 4 })
  })
  expect(router.state.location.search).toBe('?tag=novel&min_rating=4')
})
