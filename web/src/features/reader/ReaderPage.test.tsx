import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { TooltipProvider } from '@/components/ui/tooltip'
import { beginBook, removeUser, writeChunk } from '@/features/offline/library'
import { savedIds } from '@/features/offline/saved'
import type { BookDetail } from '@/features/book/queries'
import { confirmSession, currentUserQuery, startSession, type User } from '@/features/auth/current-user'
import { writeSessionMarker } from '@/features/auth/session-marker'
import { setSessionCheck } from '@/api/client'
import { openedFrom } from '@/lib/came-from-app'
import { mockOperations } from '@/mocks/handlers.generated'
import { server } from '@/mocks/node'
import type { PdfReaderHandle } from './DocumentView'
import type { PdfReaderProps } from './PdfReader'
import { progressQueue } from './progress/queue'
import { isReading, sendQueued } from './progress/send'
import { localDay, readServerClock } from './progress/serverClock'
import { Component as ReaderPage } from './ReaderPage'

/** `open`: the document is there; without it there is nothing to go to a page in. */
const reader = vi.hoisted(() => ({ props: null as unknown, goToPage: vi.fn(), open: true }))
vi.mock('./PdfReader', async () => {
  const { useImperativeHandle } = await import('react')
  return {
    PdfReader: (props: PdfReaderProps) => {
      reader.props = props
      useImperativeHandle(props.ref, () =>
        reader.open
          ? { goToPage: reader.goToPage, hideControls: () => {}, focusDocument: () => {} }
          : (null as unknown as PdfReaderHandle),
      )
      return (
        <>
          <p>Halaman awal {props.initialPage}</p>
          <TooltipProvider>{props.toolbarStart}</TooltipProvider>
        </>
      )
    },
  }
})
const props = () => reader.props as PdfReaderProps
const showTab = () => act(() => void document.dispatchEvent(new Event('visibilitychange')))

const example = (id: string) =>
  Object.values(
    mockOperations.find((op) => op.operationId === id)!.responses.find((r) => r.status === 200)!
      .examples,
  )[0] as Record<string, unknown>
const user = example('getMe') as unknown as User

let stored: Record<string, unknown>
let requests: string[]
const beacon = vi.fn<(url: string, body: string) => boolean>(() => true)

function renderPage(path = '/read/42') {
  const client = createQueryClient()
  startSession(client, user)
  const router = createMemoryRouter(
    [
      { path: '/read/:bookId', element: <ReaderPage /> },
      { path: '*', element: <p>Halaman lain</p> },
    ],
    { initialEntries: [path] },
  )
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { client, router }
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  localStorage.clear()
  requests = []
  beacon.mockClear()
  reader.goToPage.mockClear()
  reader.open = true
  Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: beacon })
  stored = { ...example('getProgress'), page: 87, client_updated_at: '2026-01-05T10:00:00Z' }
  server.use(
    http.get('*/api/books/:id/progress', () => {
      requests.push('GET')
      return HttpResponse.json(stored)
    }),
    http.put('*/api/books/:id/progress', async ({ request, params }) => {
      const body = (await request.json()) as Record<string, unknown>
      requests.push(`PUT ${String(params.id)} ${String(body.page)}`)
      stored = { ...stored, ...body }
      return HttpResponse.json({ ...stored, applied: true })
    }),
  )
})
afterEach(async () => {
  // Leaving the page sends what is left. That must not end up in the next test.
  cleanup()
  await vi.waitFor(() => expect(isReading(42)).toBe(false), { timeout: 5000 })
  server.resetHandlers()
})
afterAll(() => server.close())

it('opens the book at the stored page, with its title', async () => {
  renderPage()
  await screen.findByText('Halaman awal 87')
  const { title } = example('getBook')
  await waitFor(() => expect(document.title).toBe(`${String(title)} · Agam Bookshelf`))
  expect(props().src).toBe('/api/books/42/file')
})

describe('a book on this device, and a server that takes 6 seconds to answer', () => {
  const HERE = '2026-01-05T10:00:00Z'
  let answer: () => void
  beforeEach(async () => {
    const at = { ...example('getProgress'), book_id: 42, page: 87, client_updated_at: HERE }
    const book = { ...example('getBook'), id: 42, file_size_bytes: 8, progress: at }
    await writeChunk(await beginBook(user.id, book as unknown as BookDetail), new ArrayBuffer(8))
    localStorage.setItem(`agam.offline.${user.id}`, '[42]')
    expect(savedIds(user.id).has(42)).toBe(true)
    // Another device has read on.
    stored = { ...stored, page: 5, client_updated_at: '2026-01-05T11:00:00Z' }
    const answered = new Promise<void>((resolve) => (answer = resolve))
    server.use(
      http.get('*/api/books/:id/progress', async () => {
        requests.push('GET')
        await answered
        return HttpResponse.json(stored)
      }),
    )
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
  })
  afterEach(async () => {
    vi.useRealTimers()
    await removeUser(user.id)
  })
  async function openLate() {
    const view = renderPage()
    await waitFor(() => expect(requests).toEqual(['GET']))
    await act(() => vi.advanceTimersByTimeAsync(4000))
    await screen.findByText('Halaman awal 87')
    act(() => props().onLoad?.({ page: 87, pageCount: 320 }))
    return view
  }
  const turnTo = (page: number) => act(() => props().onPageChange!(page, 320))
  const answerNow = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
      answer()
      await vi.advanceTimersByTimeAsync(100)
    })
  const puts = () => requests.filter((request) => request.startsWith('PUT'))

  it('goes to where the other device is', async () => {
    await openLate()
    await answerNow()
    await waitFor(() => expect(reader.goToPage).toHaveBeenCalledWith(5, { offerReturn: true }))
    turnTo(5)
    await act(() => vi.advanceTimersByTimeAsync(10_000))
    expect(puts()).toEqual([])
  })

  it('also when a page was turned before, which can be gone back to', async () => {
    await openLate()
    turnTo(88)
    await answerNow()
    await waitFor(() => expect(reader.goToPage).toHaveBeenCalledWith(5, { offerReturn: true }))
    turnTo(5)
    await act(() => vi.advanceTimersByTimeAsync(10_000))
    expect(puts()).toEqual([])
    expect(progressQueue(user.id).books()).toEqual([])
    turnTo(88)
    await act(() => vi.advanceTimersByTimeAsync(10_000))
    expect(puts()).toEqual(['PUT 42 88'])
  })

  it('does not replace that position when the app is closed before the answer', async () => {
    const { router } = await openLate()
    turnTo(88)
    await act(async () => void window.dispatchEvent(new Event('pagehide')))
    expect(beacon).not.toHaveBeenCalled()
    expect(progressQueue(user.id).get(42)?.page).toBe(88)
    answer()
    // The next time.
    const client = createQueryClient()
    startSession(client, user)
    await expect(sendQueued(client, user.id, 42)).resolves.toMatchObject({ page: 5 })
    expect(puts()).toEqual([])
    expect(progressQueue(user.id).books()).toEqual([])
    await act(() => router.navigate('/'))
    await answerNow()
    expect(puts()).toEqual([])
  })

  it('nor when the reader is left before the answer', async () => {
    const { router } = await openLate()
    turnTo(88)
    await act(() => router.navigate('/'))
    await answerNow()
    await waitFor(() => expect(progressQueue(user.id).books()).toEqual([]))
    expect(puts()).toEqual([])
  })

  it('saves what was read here when nobody has read on elsewhere', async () => {
    stored = { ...stored, page: 87, client_updated_at: HERE }
    await openLate()
    turnTo(88)
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(puts()).toEqual([])
    await answerNow()
    await waitFor(() => expect(puts()).toEqual(['PUT 42 88']))
    expect(reader.goToPage).not.toHaveBeenCalled()
  })

  it.each([
    ['is lost', () => HttpResponse.error()],
    ['is a failure', () => new HttpResponse(null, { status: 502 })],
  ])('sends nothing when the answer %s, until the server has said where it is', async (_, fail) => {
    let isWell = false
    server.use(
      http.get('*/api/books/:id/progress', async () => {
        requests.push('GET')
        if (isWell) return HttpResponse.json(stored)
        await new Promise<void>((resolve) => (answer = resolve))
        return fail()
      }),
    )
    await openLate()
    turnTo(88)
    await answerNow()
    await act(() => vi.advanceTimersByTimeAsync(5000))
    expect(puts()).toEqual([])
    expect(progressQueue(user.id).get(42)?.page).toBe(88)

    isWell = true
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    await waitFor(() => expect(reader.goToPage).toHaveBeenCalledWith(5, { offerReturn: true }))
    expect(puts()).toEqual([])
  })

  it('is not taken for another device by what this one had left to send', async () => {
    stored = { ...stored, page: 87, client_updated_at: HERE }
    const seen = { page: 87, time: Date.parse(HERE) }
    const position = { percentage: 27.5, client_updated_at: '2026-01-05T10:30:00Z', seen }
    progressQueue(user.id).put(42, { ...position, page: 88 })
    const view = renderPage()
    await waitFor(() => expect(requests).toEqual(['GET']))
    await act(() => vi.advanceTimersByTimeAsync(4000))
    await screen.findByText('Halaman awal 88')
    act(() => props().onLoad?.({ page: 88, pageCount: 320 }))
    turnTo(90)
    await answerNow()
    await act(() => vi.advanceTimersByTimeAsync(10_000))
    // The server has it before its answer has reached the app.
    await waitFor(() => expect(progressQueue(user.id).books()).toEqual([]))
    expect(stored.page).toBe(90)
    expect(reader.goToPage).not.toHaveBeenCalled()
    await act(() => view.router.navigate('/'))
  })
})

describe('a link to a page', () => {
  /** The document opens where the user is and goes on to the page of the link. */
  async function follow(path = '/read/42?page=12&highlight=9', pageCount = 200) {
    const view = renderPage(path)
    await screen.findByText(/Halaman awal/)
    act(() => props().onLoad!({ page: 87, pageCount }))
    const [[target]] = reader.goToPage.mock.calls as [[number]]
    turnTo(Math.min(target, pageCount), pageCount)
    return view
  }
  const turnTo = (page: number, pageCount = 200) => act(() => props().onPageChange!(page, pageCount))
  const puts = () => requests.filter((request) => request.startsWith('PUT'))
  const closeTab = () => act(async () => void window.dispatchEvent(new Event('pagehide')))

  it('is only looking something up: the position stays, also when the tab closes', async () => {
    const { router } = await follow()
    expect(reader.goToPage.mock.calls).toEqual([[12, { offerReturn: true }]])
    await closeTab()
    expect(beacon).not.toHaveBeenCalled()
    expect(progressQueue(user.id).books()).toEqual([])
    // Reloading opens the same place.
    expect(router.state.location.search).toBe('?page=12&highlight=9')
    await act(() => router.navigate('/annotations'))
    await act(async () => {})
    expect(puts()).toEqual([])
  })

  it('does not finish the book at its last page, or beyond it', async () => {
    const { router } = await follow('/read/42?page=999')
    await act(() => router.navigate('/annotations'))
    await act(async () => {})
    expect(puts()).toEqual([])
  })

  it('does not count as opening a new book', async () => {
    stored = { ...stored, page: 1, status: 'unread', client_updated_at: null }
    const { router } = await follow()
    await act(() => router.navigate('/annotations'))
    await act(async () => {})
    expect(puts()).toEqual([])
  })

  it('is forgotten once the user moves on, and from then on pages count, also this one', async () => {
    const { router } = await follow()
    turnTo(13)
    await waitFor(() => expect(router.state.location.search).toBe(''))
    expect(router.state.historyAction).toBe('REPLACE')
    await waitFor(() => expect(puts()).toEqual(['PUT 42 13']))
    turnTo(12)
    await act(() => router.navigate('/annotations'))
    await waitFor(() => expect(puts()).toEqual(['PUT 42 13', 'PUT 42 12']))
  })

  it('keeps what was read offline before', async () => {
    const position = { page: 160, percentage: 80, client_updated_at: '2026-01-06T10:00:00Z' }
    progressQueue(user.id).put(42, position)
    const { router } = await follow()
    await act(() => router.navigate('/annotations'))
    await act(async () => {})
    expect(puts()).toEqual(['PUT 42 160'])
  })

  it('is not left because another device read on', async () => {
    await follow()
    stored = { ...stored, page: 120, client_updated_at: '2026-01-05T11:00:00Z' }
    showTab()
    await waitFor(() => expect(requests).toEqual(['GET', 'GET']))
    await act(async () => {})
    expect(reader.goToPage).toHaveBeenCalledOnce()
  })

  it('leads back to where another device read on, not to the older page here', async () => {
    const { router } = await follow()
    stored = { ...stored, page: 120, client_updated_at: '2026-01-05T11:00:00Z' }
    showTab()
    await waitFor(() => expect(requests).toEqual(['GET', 'GET']))
    await act(async () => {})
    turnTo(87) // "Kembali ke hlm. 87"
    expect(reader.goToPage).toHaveBeenLastCalledWith(120, { offerReturn: true })
    turnTo(120)
    await act(() => router.navigate('/annotations'))
    await act(async () => {})
    expect(puts()).toEqual([])
  })

  it('does not save the older page either when this tab has not heard of it', async () => {
    const { router } = await follow()
    stored = { ...stored, page: 120, client_updated_at: '2026-01-05T11:00:00Z' }
    turnTo(87)
    await act(() => router.navigate('/annotations'))
    await act(async () => {})
    expect(puts()).toEqual([])
  })
})

it('does not open at page 1 when the position cannot be loaded', async () => {
  server.use(
    http.get('*/api/books/:id/progress', () => HttpResponse.json({}, { status: 400 }), {
      once: true,
    }),
  )
  renderPage()
  await screen.findByRole('heading', { name: 'Posisi baca gagal dimuat' })
  await userEvent.click(screen.getByRole('button', { name: 'Coba lagi' }))
  await screen.findByText('Halaman awal 87')
})

it.each(['/read/abc', '/read/0'])('shows not found for %s', async (path) => {
  renderPage(path)
  await screen.findByRole('heading', { name: 'Buku tidak ditemukan' })
  expect(requests).toEqual([])
})

it('sends positions left from last time first, also of other books', async () => {
  const queue = progressQueue(user.id)
  const position = { percentage: 50, client_updated_at: '2026-01-06T10:00:00Z' }
  queue.put(42, { ...position, page: 160 })
  queue.put(43, { ...position, page: 9 })
  renderPage()
  await screen.findByText('Halaman awal 160')
  await waitFor(() => expect(queue.books()).toEqual([]))
  // Each time after asking whether another device has read on.
  expect(requests).toEqual(['GET', 'PUT 42 160', 'GET', 'PUT 43 9'])
})

it('opens where another device has read on, with the way back to what was read here offline', async () => {
  const queue = progressQueue(user.id)
  const seen = { page: 80, time: Date.parse('2026-01-04T10:00:00Z') }
  // Later than the other device, which this one never knew.
  queue.put(42, { page: 160, percentage: 50, client_updated_at: '2026-01-06T10:00:00Z', seen })
  const { router } = renderPage()
  await screen.findByText('Halaman awal 160')
  act(() => props().onLoad?.({ page: 160, pageCount: 320 }))
  expect(reader.goToPage).toHaveBeenCalledExactlyOnceWith(87, { offerReturn: true })
  act(() => props().onPageChange?.(87, 320))
  await act(() => router.navigate('/'))
  expect(requests).toEqual(['GET'])
  expect(queue.books()).toEqual([])

  // Until the user reads on here.
  await act(() => router.navigate('/read/42'))
  await screen.findByText('Halaman awal 160')
  act(() => props().onPageChange?.(88, 320))
  await act(() => router.navigate('/'))
  await waitFor(() => expect(requests.at(-1)).toBe('PUT 42 88'))
  await act(() => router.navigate('/read/42'))
  await screen.findByText('Halaman awal 88')
})

it('hands the position over when the tab closes', async () => {
  renderPage()
  await screen.findByText('Halaman awal 87')
  act(() => props().onPageChange?.(88, 320))
  await act(async () => void window.dispatchEvent(new Event('pagehide')))
  expect(beacon).toHaveBeenCalledOnce()
  const [url, body] = beacon.mock.lastCall!
  expect(url).toBe('/api/books/42/progress')
  expect(JSON.parse(body)).toMatchObject({ page: 88, percentage: 27.5 })
})

it('sends nothing for another account, and keeps the position for its owner', async () => {
  const { client } = renderPage()
  await screen.findByText('Halaman awal 87')
  server.use(http.get('*/api/auth/me', () => HttpResponse.json({ ...user, id: 999 })))
  act(() => writeSessionMarker(999)) // another tab logged in as somebody else
  act(() => props().onPageChange?.(88, 320))
  await act(async () => void window.dispatchEvent(new Event('pagehide')))
  await waitFor(() => expect(client.getQueryData(currentUserQuery.queryKey)?.id).toBe(999))
  expect(beacon).not.toHaveBeenCalled()
  expect(requests.filter((request) => request.startsWith('PUT'))).toEqual([])
  expect(progressQueue(user.id).get(42)?.page).toBe(88)
})

it('moves to the page of another device when the tab is shown again', async () => {
  renderPage()
  await screen.findByText('Halaman awal 87')
  stored = { ...stored, page: 120, client_updated_at: '2026-01-05T11:00:00Z' }
  showTab()
  await waitFor(() => expect(reader.goToPage).toHaveBeenCalledWith(120, { offerReturn: true }))
})

it('keeps the page of another device until the document is open, and does not overwrite it', async () => {
  // Still downloading, waiting for its password, or failed until "Coba lagi": no handle yet.
  reader.open = false
  const { client } = renderPage()
  await screen.findByText('Halaman awal 87')
  stored = { ...stored, page: 120, client_updated_at: '2026-01-05T11:00:00Z' }
  showTab()
  await waitFor(() => expect(requests).toEqual(['GET', 'GET']))
  await act(async () => {})
  expect(reader.goToPage).not.toHaveBeenCalled()

  reader.open = true
  act(() => client.setQueryData(['books', 42], (old: object) => ({ ...old, title: 'Siap' })))
  await waitFor(() => expect(document.title).toMatch('Siap'))
  act(() => props().onLoad?.({ page: 87, pageCount: 320 }))
  expect(reader.goToPage).toHaveBeenCalledExactlyOnceWith(120, { offerReturn: true })
  await act(async () => void window.dispatchEvent(new Event('pagehide')))
  expect(beacon).not.toHaveBeenCalled()
  expect(requests).toEqual(['GET', 'GET'])
})

it('learns the time of the server also when it opens by sending what was queued', async () => {
  const ahead = 3_600_000
  const date = () => new Date(Date.now() - ahead).toUTCString()
  server.use(
    http.put('*/api/books/:id/progress', async ({ request }) => {
      stored = { ...stored, ...((await request.json()) as object) }
      return HttpResponse.json({ ...stored, applied: true }, { headers: { Date: date() } })
    }),
  )
  const position = { page: 160, percentage: 50, client_updated_at: '2026-01-06T10:00:00Z' }
  progressQueue(user.id).put(42, position)
  renderPage()
  await screen.findByText('Halaman awal 160')
  act(() => props().onPageChange?.(161, 320))
  await act(async () => void window.dispatchEvent(new Event('pagehide')))
  const { client_updated_at: time } = JSON.parse(beacon.mock.lastCall![1]) as Record<string, string>
  expect(Math.abs(Date.parse(time) - (Date.now() - ahead))).toBeLessThan(10_000)
  readServerClock(new Response(null, { headers: { Date: new Date().toUTCString() } }), Date.now())
})

it('loads "Lanjutkan membaca" for the catalog once the last position is saved', async () => {
  const { client, router } = renderPage()
  await screen.findByText('Halaman awal 87')
  const load = vi.fn(async () => {
    requests.push('GET continue')
    return { items: [] }
  })
  await client.fetchQuery({ queryKey: ['books', 'continue'], queryFn: load })
  const list = vi.fn(async () => ({ items: [] }))
  await client.fetchQuery({ queryKey: ['books', 'list'], queryFn: list })
  client.setQueryData(['achievements', '2026-12-26'], null)
  act(() => props().onPageChange?.(88, 320))
  await act(() => router.navigate('/'))
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
  expect(requests.slice(-2)).toEqual(['PUT 42 88', 'GET continue'])
  expect(list).toHaveBeenCalledOnce() // only when it is shown again
  expect(client.getQueryState(['books', 'list'])?.isInvalidated).toBe(true)
  expect(client.getQueryState(['achievements', '2026-12-26'])?.isInvalidated).toBe(true)
})

it('loads "Lanjutkan membaca" after the first saved position, while the book is still open', async () => {
  const { client } = renderPage()
  await screen.findByText('Halaman awal 87')
  const load = vi.fn(async () => ({ items: [] }))
  await client.fetchQuery({ queryKey: ['books', 'continue'], queryFn: load })
  act(() => props().onPageChange?.(88, 320))
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
  expect(requests.at(-1)).toBe('PUT 42 88')
})

it('has the numbers of the series loaded again when a position that was left over is sent', async () => {
  const client = createQueryClient()
  startSession(client, user)
  const keys = [
    ['books', 'filter-values', 'series', '', 'book_count'],
    ['books', 'series', 'Juru Peta'],
    ['books', 'filter-values', 'tag', '', 'book_count'],
    ['books', 'list'],
  ]
  for (const key of keys) client.setQueryData(key, [])
  progressQueue(user.id).put(42, {
    page: 320,
    percentage: 100,
    client_updated_at: '2026-12-06T10:00:00Z',
  })
  await sendQueued(client, user.id, 42)
  expect(keys.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([true, true, false, false])
})

it('asks once, not for every time the tab is shown', async () => {
  renderPage()
  await screen.findByText('Halaman awal 87')
  for (let i = 0; i < 20; i++) showTab()
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
  expect(requests).toEqual(['GET', 'GET'])
})

it('ignores the position of somebody else who signed in meanwhile', async () => {
  const { client } = renderPage()
  await screen.findByText('Halaman awal 87')
  progressQueue(user.id).put(42, {
    page: 88,
    percentage: 27.5,
    client_updated_at: '2026-01-05T10:30:00Z',
  })
  server.use(http.get('*/api/auth/me', () => HttpResponse.json({ ...user, id: 999 })))
  stored = { ...stored, page: 120, client_updated_at: '2026-01-05T11:00:00Z' }
  act(() => writeSessionMarker(999))
  showTab()
  await waitFor(() => expect(client.getQueryData(currentUserQuery.queryKey)?.id).toBe(999))
  expect(reader.goToPage).not.toHaveBeenCalled()
  expect(progressQueue(user.id).get(42)?.page).toBe(88)
})

it('checks the session when the file answers 401', async () => {
  const { client } = renderPage()
  await screen.findByText('Halaman awal 87')
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  act(() => props().onError?.({ code: 'not_found', status: 404, cause: null }))
  expect(invalidate).not.toHaveBeenCalled()
  act(() => props().onError?.({ code: 'unauthorized', status: 401, cause: null }))
  expect(invalidate).toHaveBeenCalledWith({ queryKey: currentUserQuery.queryKey })
})

it('sends the last page when going back to the book', async () => {
  const { router } = renderPage()
  await screen.findByText('Halaman awal 87')
  act(() => props().onPageChange?.(90, 320))
  await act(() => router.navigate('/books/42'))
  await waitFor(() => expect(requests).toContain('PUT 42 90'))
})

it.each([
  ['to where the user came from', { fromApp: true }, '/?q=laut'],
  ['to the book when opened from outside', null, '/books/42'],
])('goes back %s', async (_, state, expected) => {
  const { router } = renderPage('/?q=laut')
  await act(() => router.navigate('/read/42', { state }))
  await screen.findByText('Halaman awal 87')
  await userEvent.click(screen.getByRole('link', { name: 'Kembali ke detail buku' }))
  await screen.findByText('Halaman lain')
  expect(router.state.location.pathname + router.state.location.search).toBe(expected)
})

it.each([
  ['/books/42', 'Kembali ke detail buku'],
  ['/annotations', 'Kembali ke anotasi'],
  ['/annotations/42', 'Kembali ke anotasi'],
  ['/shelves/3', 'Kembali'],
  ['/books/4', 'Kembali'],
])('names the way back to %s, also for a new tab', async (from, name) => {
  const { router } = renderPage(`${from}?q=laut`)
  await act(() => router.navigate('/read/42', { state: openedFrom(from) }))
  await screen.findByText('Halaman awal 87')
  const link = screen.getByRole('link', { name })
  expect(link.getAttribute('href')).toBe(from)
  await userEvent.click(link)
  await screen.findByText('Halaman lain')
  expect(router.state.location.pathname + router.state.location.search).toBe(`${from}?q=laut`)
})

describe('the pages that are read', () => {
  let records: { book_id: number; day: string; pages: number[] }[]
  let fail: number | null
  const show = (...pages: number[]) => act(() => props().onPagesShown!(pages))
  const pass = (seconds: number) => act(() => vi.advanceTimersByTimeAsync(seconds * 1000))
  const hide = (state: 'hidden' | 'visible') =>
    act(async () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: state })
      document.dispatchEvent(new Event('visibilitychange'))
    })
  const pagesRead = () => records.map(({ pages }) => pages.join())
  beforeEach(() => {
    records = []
    fail = null
    server.use(
      http.post('*/api/reading', async ({ request }) => {
        records.push((await request.json()) as (typeof records)[number])
        return new HttpResponse(null, { status: fail ?? 204 })
      }),
      http.get('*/api/achievements', () => HttpResponse.json(example('getAchievements'))),
    )
    vi.useFakeTimers({ shouldAdvanceTime: true })
  })
  afterEach(() => {
    vi.useRealTimers()
    Reflect.deleteProperty(document, 'visibilityState')
  })
  async function openAt(page: number) {
    const view = renderPage()
    await screen.findByText('Halaman awal 87')
    show(page)
    return view
  }

  it('are sent when the reader closes, and the position is saved as before', async () => {
    const { router } = await openAt(87)
    await pass(21)
    act(() => props().onPageChange!(88, 320))
    show(88)
    await pass(11)
    expect(records).toEqual([])
    await act(() => router.navigate('/'))
    await waitFor(() => expect(records).toEqual([{ book_id: 42, day: localDay(), pages: [87, 88] }]))
    expect(requests.filter((request) => request.startsWith('PUT'))).toEqual(['PUT 42 88'])
    expect(vi.getTimerCount()).toBeLessThan(10)
  })

  it('are sent when the tab is hidden, and time stops until it is shown again', async () => {
    await openAt(87)
    await pass(21)
    await hide('hidden')
    await act(async () => void window.dispatchEvent(new Event('pagehide')))
    await waitFor(() => expect(pagesRead()).toEqual(['87']))
    show(88)
    await pass(30)
    await hide('hidden')
    expect(pagesRead()).toEqual(['87'])
    await hide('visible')
    await pass(11)
    await hide('hidden')
    await waitFor(() => expect(pagesRead()).toEqual(['87', '88']))
  })

  it('wait on the device when the server fails, and the position does not', async () => {
    fail = 500
    const { router } = await openAt(87)
    await pass(21)
    act(() => props().onPageChange!(88, 320))
    await act(() => router.navigate('/'))
    await waitFor(() => expect(records).toHaveLength(1))
    await waitFor(() => expect(stored.page).toBe(88))
    expect(localStorage.getItem(`agam.reader.read.${user.id}`)).toContain('"waiting":[87]')
  })

  it('count only while there is a sign of the user', async () => {
    const { router } = await openAt(87)
    const move = (screenX: number) =>
      act(() => {
        const event = new MouseEvent('pointermove', { screenX, screenY: 5 })
        window.dispatchEvent(event)
      })
    move(5)
    await pass(61)
    show(88) // by another device
    await pass(61)
    // The mouse lies still; the browser reports it because the page moved.
    move(5)
    await pass(61)
    act(() => props().onUserScroll!())
    await pass(11)
    await act(() => router.navigate('/'))
    await waitFor(() => expect(pagesRead()).toEqual(['87,88']))
  })

  it('are never sent for another account', async () => {
    const { client } = await openAt(87)
    // As in app/session.ts.
    const stopChecking = setSessionCheck(() => confirmSession(client))
    await pass(21)
    server.use(http.get('*/api/auth/me', () => HttpResponse.json({ ...user, id: 999 })))
    act(() => writeSessionMarker(999))
    await hide('hidden')
    await pass(1)
    stopChecking()
    expect(records).toEqual([])
    expect(localStorage.getItem(`agam.reader.read.${user.id}`)).toContain('"waiting":[87]')
  })
})
