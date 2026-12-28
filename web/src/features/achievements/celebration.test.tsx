import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { currentUserQuery, type User } from '@/features/auth/current-user'
import type { Book } from '@/features/book/book'
import { homeRoutes } from '@/features/home/routes'
import { wipe } from '@/features/offline/wipe'
import { localDay, readServerClock } from '@/features/reader/progress/serverClock'
import { sendReads } from '@/features/reader/reading/send'
import { server } from '@/mocks/node'
import { addRead, forgetReads } from '@/lib/read-queue'
import { forgetCelebrated, goalMark, isCelebrated, markCelebrated, sendCelebrated } from './celebrated'
import { keepAchievements } from './kept'
import { achievementsRoutes } from './routes'
import type { Achievements } from './streak'

const ME = 1
const book = (id: number, change: Partial<Book> = {}) =>
  ({
    id,
    title: `Buku ${id}`,
    authors: ['Ratna'],
    tags: [],
    series: null,
    series_index: null,
    page_count: 214,
    cover_url: null,
    is_private: false,
    progress: null,
    ...change,
  }) as Book
const inSeries = (id: number, index: number, change: Partial<Book> = {}) =>
  book(id, { series: 'Gang Kenanga', series_index: index, ...change })
const reading = { page: 94, percentage: 44, status: 'reading' } as Book['progress']

/** What the server knows; the marks change it, as they do there. */
let stored: Achievements
let finished: NonNullable<Achievements['finished']>[]
let updates: object[]
let failWith: number | null
let current: Book[]

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  updates = []
  finished = []
  failWith = null
  current = [book(6, { title: 'Surat', progress: reading })]
  stored = {
    today: localDay(),
    goal: 20,
    pages_today: 20,
    goal_celebrated: false,
    streak: 12,
    longest_streak: 21,
    week: ['read', 'read', 'rest', 'read', 'read', 'read', 'read'],
    badges: [],
    next_badge: null,
    series: null,
    finished: null,
  }
  const empty = () => HttpResponse.json({ items: [], next_cursor: null })
  server.use(
    http.get('*/api/achievements', () =>
      HttpResponse.json({ ...stored, finished: finished[0] ?? null }),
    ),
    http.patch('*/api/achievements', async ({ request }) => {
      const update = (await request.json()) as {
        goal?: Achievements['goal']
        goal_celebrated_on?: string
        celebrated_book_id?: number
      }
      updates.push(update)
      if (failWith === 0) return HttpResponse.error()
      if (failWith)
        return HttpResponse.json({ error: { code: 'x', message: 'x' } }, { status: failWith })
      stored.goal = update.goal ?? stored.goal
      stored.goal_celebrated ||= update.goal_celebrated_on === stored.today
      finished = finished.filter((item) => item.book.id !== update.celebrated_book_id)
      return new HttpResponse(null, { status: 204 })
    }),
    http.get('*/api/auth/me', () => HttpResponse.json({ id: ME, role: 'reader' })),
    http.post('*/api/reading', () => new HttpResponse(null, { status: 204 })),
    http.get('*/api/books/continue-reading', () => HttpResponse.json({ items: current })),
    http.get('*/api/series/continue', empty),
    http.get('*/api/series', empty),
    http.get('*/api/books', () => HttpResponse.json({ items: [book(9)], next_cursor: null })),
  )
})
afterEach(() => {
  act(() => onlineManager.setOnline(true))
  forgetReads(ME)
  forgetCelebrated(ME)
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
  server.resetHandlers()
})
afterAll(() => server.close())

/** A device that starts: the same storage, but nothing in memory. */
function open(at = '/') {
  const client = createQueryClient()
  client.setQueryData(currentUserQuery.queryKey, { id: ME, role: 'reader' } as User)
  const router = createMemoryRouter(
    [
      {
        children: [...homeRoutes, ...achievementsRoutes, { path: '*', element: <h1>Lain</h1> }],
      },
    ],
    { initialEntries: [at] },
  )
  const { container } = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { client, router, container }
}
const goal = () => screen.findByRole('dialog', { name: 'Target hari ini tercapai' })
const finish = () => screen.findByRole('dialog', { name: 'Buku selesai' })
/** Long enough for everything on the page to have arrived. */
async function expectNone(root: { container: HTMLElement }) {
  await waitFor(() => expect(within(root.container).getByLabelText('Pencapaian')).toBeTruthy())
  await act(() => new Promise((resolve) => setTimeout(resolve, 150)))
  expect(screen.queryByRole('dialog')).toBeNull()
}
async function visitAgain({ router }: ReturnType<typeof open>) {
  await act(() => router.navigate('/lain'))
  await act(() => router.navigate('/'))
}

describe('the goal', () => {
  it('is celebrated once, with the way back into the book', async () => {
    const app = open()
    const dialog = within(await goal())
    expect(dialog.getByRole('img', { name: '20 dari 20 halaman hari ini' })).toBeTruthy()
    expect(dialog.getByText('Runtut 12 hari')).toBeTruthy()
    const link = dialog.getByRole('link', { name: 'Lanjut dari halaman 94' })
    expect(link.getAttribute('href')).toBe('/read/6')
    expect(document.activeElement).toBe(link)
    await waitFor(() => expect(updates).toEqual([{ goal_celebrated_on: stored.today }]))
    await userEvent.click(dialog.getByRole('button', { name: 'Cukup untuk hari ini' }))
    await visitAgain(app)
    await expectNone(app)
    cleanup()
    await expectNone(open())
    expect(updates).toHaveLength(1)
  })

  it('tells screen readers what was reached', async () => {
    open()
    const ids = (await goal()).getAttribute('aria-describedby')!.split(' ')
    const parts = ids.map((id) => document.getElementById(id)!)
    expect(parts[0]!.querySelector('[role=img]')!.getAttribute('aria-label')).toBe(
      '20 dari 20 halaman hari ini',
    )
    expect(parts[1]!.textContent).toContain('Runtut 12 hari')
  })

  it('has only one button when no book is being read', async () => {
    current = []
    open()
    const dialog = within(await goal())
    expect(dialog.queryByRole('link')).toBeNull()
    expect(document.activeElement).toBe(dialog.getByRole('button', { name: 'Cukup untuk hari ini' }))
  })

  it('is not celebrated again on another device, nor before it is reached', async () => {
    stored.goal_celebrated = true
    await expectNone(open())
    cleanup()
    stored = { ...stored, goal_celebrated: false, pages_today: 19 }
    await expectNone(open())
    expect(updates).toEqual([])
  })

  it('is celebrated in one of two tabs', async () => {
    open()
    open()
    await goal()
    await waitFor(() => expect(updates).toHaveLength(1))
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)))
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
  })

  it('does not trust an answer from before the visit', async () => {
    stored.pages_today = 5
    const app = open()
    await expectNone(app)
    await act(() => app.router.navigate('/lain'))
    // Reached here meanwhile, and celebrated on another device.
    app.client.setQueryData(['achievements', stored.today], { ...stored, pages_today: 20 })
    stored = { ...stored, pages_today: 20, goal_celebrated: true }
    server.use(
      http.get('*/api/achievements', async () => {
        await new Promise((resolve) => setTimeout(resolve, 1000))
        return HttpResponse.json(stored)
      }),
    )
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)))
    await act(() => app.router.navigate('/'))
    await act(() => new Promise((resolve) => setTimeout(resolve, 800))) // the old answer is shown
    await expectNone(app)
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)))
    await expectNone(app)
    expect(updates).toEqual([])
  })

  it('does not count pages that the server may have counted already', async () => {
    stored.pages_today = 15
    server.use(http.post('*/api/reading', () => new HttpResponse(null, { status: 500 })))
    addRead(ME, { day: localDay(), book: 6, pages: [1, 2, 3, 4, 5] }, localDay())
    await expectNone(open())
  })

  it.each([0, 500, 503, 422, 404])('is not shown again when its mark fails with %s', async (status) => {
    failWith = status
    let app = open()
    await goal()
    await waitFor(() => expect(updates.length).toBeGreaterThan(0))
    await userEvent.keyboard('{Escape}')
    await visitAgain(app)
    await expectNone(app)
    cleanup()
    failWith = null
    updates = []
    app = open()
    await expectNone(app)
    // Only what is refused for good is not sent any more.
    expect(updates).toEqual(status === 422 ? [] : [{ goal_celebrated_on: stored.today }])
  })

  it('waits for the next visit when the page is already being used', async () => {
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    server.use(
      http.get('*/api/achievements', async () => {
        await held
        return HttpResponse.json(stored)
      }),
    )
    const app = open()
    const link = await screen.findByRole('link', { name: 'Lanjutkan: Surat' })
    act(() => link.focus())
    await userEvent.keyboard('{Shift}')
    release()
    await expectNone(app)
    expect(document.activeElement).toBe(link)
    expect(updates).toEqual([])
    await visitAgain(app)
    await goal()
  })

  it('is celebrated when the app is looked at again', async () => {
    stored.pages_today = 5
    const app = open()
    await expectNone(app)
    stored.pages_today = 20
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('visibilitychange'))
    })
    await goal()
  })

  it('is not celebrated on other pages', async () => {
    open('/achievements')
    await screen.findByText('Target hari ini tercapai')
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('is not celebrated when it is only lowered, also with pages from another device', async () => {
    stored.pages_today = 8
    const app = open('/achievements')
    await userEvent.click(await screen.findByRole('button', { name: 'Ubah target harian' }))
    stored.pages_today = 12
    await userEvent.click(await screen.findByRole('radio', { name: '10' }))
    await userEvent.click(screen.getByRole('button', { name: 'Simpan target' }))
    await waitFor(() => expect(updates).toEqual([{ goal: 10, goal_celebrated_on: stored.today }]))
    // Also when the connection is lost right after it.
    act(() => onlineManager.setOnline(false))
    await act(() => app.router.navigate('/'))
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)))
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => onlineManager.setOnline(true))
    await expectNone(app)
  })
})

describe('without a connection', () => {
  const pages = (count: number) => Array.from({ length: count }, (_, index) => index + 1)

  it('is celebrated from what was read here, and told later', async () => {
    stored.pages_today = 0
    keepAchievements(ME, stored)
    onlineManager.setOnline(false)
    addRead(ME, { day: localDay(), book: 6, pages: pages(20) }, localDay())
    const app = open()
    await goal()
    expect(updates).toEqual([])
    await userEvent.keyboard('{Escape}')
    stored.pages_today = 20
    act(() => onlineManager.setOnline(true))
    await waitFor(() => expect(updates).toEqual([{ goal_celebrated_on: stored.today }]))
    await expectNone(app)
    await visitAgain(app)
    await expectNone(app)
  })

  it('is not celebrated for pages of another day', async () => {
    stored.pages_today = 0
    keepAchievements(ME, stored)
    onlineManager.setOnline(false)
    addRead(ME, { day: localDay(Date.now() - 86_400_000), book: 6, pages: pages(40) }, localDay())
    open()
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('leaves a finished book for later', async () => {
    keepAchievements(ME, {
      ...stored,
      goal_celebrated: true,
      finished: { book: book(6), days: 2, next_in_series: null },
    })
    onlineManager.setOnline(false)
    open()
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('a finished book', () => {
  it('leads to the next one of its series, and goes before the goal', async () => {
    finished = [
      { book: inSeries(6, 2, { title: 'Surat' }), days: 9, next_in_series: inSeries(7, 3) },
    ]
    const app = open()
    const dialog = within(await finish())
    expect(dialog.getByText('214 halaman dalam 9 hari')).toBeTruthy()
    expect(dialog.getByText('Gang Kenanga #3')).toBeTruthy()
    const link = dialog.getByRole('link', { name: 'Mulai buku #3' })
    expect(link.getAttribute('href')).toBe('/read/7')
    await waitFor(() => expect(updates).toEqual([{ celebrated_book_id: 6 }]))
    await userEvent.click(dialog.getByRole('button', { name: 'Nanti saja' }))
    await expectNone(app)
    await visitAgain(app)
    await goal()
    // Apart, because the server stores all of an update or nothing.
    await waitFor(() =>
      expect(updates).toEqual([{ celebrated_book_id: 6 }, { goal_celebrated_on: stored.today }]),
    )
  })

  it('has one button without a next one, and no days when they are not known', async () => {
    finished = [{ book: book(6, { title: 'Surat' }), days: null, next_in_series: null }]
    open()
    const dialog = await finish()
    expect(within(dialog).getByText('214 halaman')).toBeTruthy()
    expect(within(dialog).queryByText('Berikutnya di seri ini')).toBeNull()
    expect(within(dialog).queryByRole('link')).toBeNull()
    expect(document.activeElement?.textContent).toBe('Tutup')
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('is followed by another one on the next visit', async () => {
    stored.goal_celebrated = true
    finished = [6, 7].map((id) => ({ book: book(id), days: 1, next_in_series: null }))
    const app = open()
    expect((await finish()).textContent).toContain('Buku 6')
    await waitFor(() => expect(finished).toHaveLength(1))
    await userEvent.keyboard('{Escape}')
    await visitAgain(app)
    expect((await finish()).textContent).toContain('Buku 7')
  })

  it('says so when the next one was started already', async () => {
    finished = [
      { book: inSeries(6, 2), days: 9, next_in_series: inSeries(7, 2.5, { progress: reading }) },
    ]
    open()
    expect(await screen.findByRole('link', { name: 'Lanjutkan buku #2,5' })).toBeTruthy()
  })
})

describe('the marks', () => {
  const client = () => {
    const client = createQueryClient()
    client.setQueryData(currentUserQuery.queryKey, { id: ME } as User)
    return client
  }

  it('are of one account, and gone after it logs out', async () => {
    markCelebrated(ME, goalMark('2026-12-26'))
    expect(isCelebrated(2, goalMark('2026-12-26'))).toBe(false)
    // After a flight to the west.
    expect(isCelebrated(ME, goalMark('2026-12-25'))).toBe(true)
    expect(isCelebrated(ME, goalMark('2026-12-27'))).toBe(false)
    await wipe(ME)
    expect(isCelebrated(ME, goalMark('2026-12-26'))).toBe(false)
  })

  it('stay with what waits to be sent when that is kept', async () => {
    markCelebrated(ME, goalMark('2026-12-26'))
    await wipe(ME, true)
    expect(isCelebrated(ME, goalMark('2026-12-26'))).toBe(true)
  })

  it('of a day to come, from a clock that was wrong, do not hold up the celebration', async () => {
    markCelebrated(ME, goalMark(localDay(Date.now() + 30 * 86_400_000)))
    failWith = 422
    expect(await sendCelebrated(client(), ME)).toBe(false)
    failWith = null
    open()
    await goal()
  })

  it('learn from the refusal itself that the clock is wrong', async () => {
    const day = 86_400_000
    const today = localDay()
    const now = Date.now
    vi.spyOn(Date, 'now').mockImplementation(() => now() + 30 * day)
    markCelebrated(ME, goalMark(localDay()))
    server.use(
      http.patch('*/api/achievements', () =>
        HttpResponse.json(
          { error: { code: 'validation_failed', message: 'x' } },
          { status: 422, headers: { Date: new Date(now()).toUTCString() } },
        ),
      ),
    )
    await sendCelebrated(client(), ME)
    expect(localDay()).toBe(today)
    expect(isCelebrated(ME, goalMark(today))).toBe(false)
    vi.restoreAllMocks()
    readServerClock(new Response(null, { headers: { Date: new Date().toUTCString() } }), Date.now())
  })

  it('go along with what is read, also when nothing of that waits', async () => {
    markCelebrated(ME, 'book:6')
    expect(await sendReads(client(), ME)).toBe(false)
    expect(updates).toEqual([{ celebrated_book_id: 6 }])
  })

  it('that are refused do not hold up the others', async () => {
    markCelebrated(ME, goalMark('2026-01-01'))
    markCelebrated(ME, 'book:6')
    const sent: unknown[] = []
    server.use(
      http.patch('*/api/achievements', async ({ request }) => {
        const body = (await request.json()) as object
        sent.push(body)
        return 'goal_celebrated_on' in body
          ? HttpResponse.json({ error: { code: 'validation_failed', message: 'x' } }, { status: 422 })
          : new HttpResponse(null, { status: 204 })
      }),
    )
    expect(await sendCelebrated(client(), ME)).toBe(true)
    expect(await sendCelebrated(client(), ME)).toBe(false)
    expect(sent).toEqual([{ goal_celebrated_on: '2026-01-01' }, { celebrated_book_id: 6 }])
  })

  it('work for as long as the page is open when nothing can be stored', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full')
    })
    failWith = 500
    const app = open()
    await goal()
    await userEvent.keyboard('{Escape}')
    await visitAgain(app)
    await expectNone(app)
  })

  describe('when the storage is full', () => {
    const yesterday = () => goalMark(localDay(Date.now() - 86_400_000))
    const fill = () =>
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('full', 'QuotaExceededError')
      })

    it('are sent once, and the numbers are not asked for again and again', async () => {
      markCelebrated(ME, yesterday())
      fill()
      stored.goal_celebrated = true
      finished = [{ book: book(6), days: 1, next_in_series: null }]
      let asked = 0
      server.use(
        http.get('*/api/achievements', () => {
          asked++
          return HttpResponse.json({ ...stored, finished: finished[0] ?? null })
        }),
      )
      // Something keeps waiting, so the answers stay of interest.
      finished.push({ book: book(7), days: 1, next_in_series: null })
      open()
      await finish()
      await act(() => new Promise((resolve) => setTimeout(resolve, 500)))
      expect(updates).toHaveLength(2)
      expect(asked).toBeLessThanOrEqual(4)
    })

    it('are not sent again after they arrived', async () => {
      markCelebrated(ME, yesterday())
      fill()
      expect(await sendCelebrated(client(), ME)).toBe(true)
      expect(await sendCelebrated(client(), ME)).toBe(false)
      expect(updates).toHaveLength(1)
    })

    it('do not come back once they are removed', async () => {
      const future = goalMark(localDay(Date.now() + 30 * 86_400_000))
      markCelebrated(ME, future)
      fill()
      failWith = 422
      await sendCelebrated(client(), ME)
      expect(isCelebrated(ME, goalMark(localDay()))).toBe(false)
      markCelebrated(ME, 'book:6')
      expect(isCelebrated(ME, goalMark(localDay()))).toBe(false)
      forgetCelebrated(ME)
      expect(isCelebrated(ME, 'book:6')).toBe(false)
    })
  })

  it('are not sent again only because the same answer comes again', async () => {
    failWith = 500
    const { client } = open()
    await goal()
    await waitFor(() => expect(updates).toHaveLength(1))
    for (let time = 0; time < 3; time++) {
      await act(() => new Promise((resolve) => setTimeout(resolve, 5)))
      await act(() => client.invalidateQueries({ queryKey: ['achievements'] }))
    }
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(updates).toHaveLength(1)
  })

  it('survive a broken storage', () => {
    localStorage.setItem('agam.celebrated.1', '{"goal:x":true,"book:6":"ya","__proto__":1}')
    expect(isCelebrated(ME, 'book:6')).toBe(true)
    expect(isCelebrated(ME, goalMark('2026-12-26'))).toBe(false)
    localStorage.setItem('agam.celebrated.1', '{')
    expect(isCelebrated(ME, 'book:6')).toBe(false)
  })
})
