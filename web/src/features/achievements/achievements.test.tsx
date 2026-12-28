import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { currentUserQuery, type User } from '@/features/auth/current-user'
import { savedKey } from '@/features/offline/saved'
import { wipe } from '@/features/offline/wipe'
import { server } from '@/mocks/node'
import type { BookDetail } from '@/features/book/queries'
import { beginBook, refresh, writeChunk } from '@/features/offline/library'
import { keepAchievements } from './kept'
import { keptAchievements } from './kept-answer'
import { localDay } from '@/features/reader/progress/serverClock'
import { waitingReads } from '@/lib/read-pages'
import { addRead, forgetReads } from '@/lib/read-queue'
import { refreshAchievements } from './queries'
import { achievementsRoutes } from './routes'
import type { Achievements } from './streak'

const ME = 1
let stored: Achievements
let updates: object[]
let books: object[]

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  updates = []
  books = [
    {
      id: 6,
      title: 'Surat',
      page_count: 214,
      progress: { page: 86, status: 'reading' },
    },
  ]
  stored = {
    today: localDay(),
    goal: 20,
    pages_today: 12,
    goal_celebrated: false,
    streak: 12,
    longest_streak: 21,
    week: ['read', 'read', 'rest', 'read', 'read', 'read', 'none'],
    badges: [
      { id: 'first_book', earned_on: '2026-12-04', current: 1, target: 1 },
      { id: 'streak_7', earned_on: '2026-12-20', current: 7, target: 7 },
      { id: 'pages_1000', earned_on: null, current: 12, target: 1000 },
      { id: 'series', earned_on: null, current: 3, target: 4 },
      { id: 'streak_30', earned_on: null, current: 12, target: 30 },
      { id: 'streak_100', earned_on: null, current: 12, target: 100 },
    ],
    next_badge: 'series',
    series: { name: 'Juru Peta', next_book: { id: 4, title: 'Mercu' } },
    finished: null,
  }
  server.use(
    http.get('*/api/achievements', () => HttpResponse.json(stored)),
    http.patch('*/api/achievements', async ({ request }) => {
      const update = (await request.json()) as Partial<Achievements>
      updates.push(update)
      stored = { ...stored, goal: update.goal ?? stored.goal }
      return new HttpResponse(null, { status: 204 })
    }),
    http.get('*/api/books/continue-reading', () => HttpResponse.json({ items: books })),
  )
})
afterEach(() => {
  act(() => onlineManager.setOnline(true))
  vi.restoreAllMocks()
  localStorage.clear()
  server.resetHandlers()
})
afterAll(() => server.close())

function open(prepare?: (client: ReturnType<typeof createQueryClient>) => void) {
  const client = createQueryClient()
  client.setQueryData(currentUserQuery.queryKey, {
    id: ME,
    role: 'reader',
  } as User)
  prepare?.(client)
  const router = createMemoryRouter(
    [...achievementsRoutes, { path: '*', element: <h1>Lain</h1> }],
    { initialEntries: ['/achievements'] },
  )
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}
const badges = async () => within(await screen.findByRole('region', { name: 'Lencana' }))

describe('the page', () => {
  it('has the goal, the streak and all badges', async () => {
    open()
    const list = await badges()
    expect(list.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      '1bukuBuku pertama 4 Des 2026',
      '7hariRuntut 7 hari 20 Des 2026',
      '1.000halaman1.000 halaman 988 halaman lagi',
      '1seriSatu seri tamat 1 buku lagi',
      '30hariRuntut 30 hari 18 hari lagi',
      '100hariRuntut 100 hari 88 hari lagi',
    ])
    expect(list.getAllByRole('img', { name: 'Sudah didapat' })).toHaveLength(2)
    expect(await screen.findByText('8 lagi, sampai halaman 94 di Surat.')).toBeTruthy()
    expect(screen.getByText(/^Terpanjang 21 hari\./)).toBeTruthy()
    const week = within(screen.getByRole('list', { name: 'Minggu ini' })).getAllByRole('listitem')
    expect(week[2]!.textContent).toContain('Rabu, libur, runtutan tetap jalan')
  })

  it('leads to the book that is missing for the series', async () => {
    open()
    const list = await badges()
    expect(list.getByText('Tinggal Mercu.')).toBeTruthy()
    expect(list.getByRole('link', { name: 'Mulai Mercu' }).getAttribute('href')).toBe('/read/4')
  })

  it('says "Lanjutkan" when that book is being read, and how many are missing', async () => {
    stored.badges[3] = { id: 'series', earned_on: null, current: 1, target: 4 }
    books = [
      {
        id: 4,
        title: 'Mercu',
        page_count: 200,
        progress: { page: 3, status: 'reading' },
      },
    ]
    open()
    const list = await badges()
    expect(await list.findByRole('link', { name: 'Lanjutkan Mercu' })).toBeTruthy()
    expect(list.getAllByText('3 buku lagi')).toHaveLength(2)
  })

  describe('when there are more books being read than are asked for', () => {
    const progress = (status: string) => ({ id: 4, progress: { status } }) as BookDetail
    beforeEach(() => {
      books = [6, 7, 8, 9].map((id) => ({
        ...{ id, title: `Buku ${id}`, page_count: 100 },
        progress: { page: 2, status: 'reading' },
      }))
    })
    const label = async () => {
      await screen.findByText(/di Buku 6/)
      return (await badges()).getByRole('link').textContent
    }

    it('says "Buka" for a book that nothing is known about', async () => {
      open()
      expect(await label()).toBe('Buka')
    })

    it.each([
      ['reading', 'Lanjutkan'],
      ['unread', 'Mulai'],
    ])('knows it from the page of the book: %s', async (status, expected) => {
      open((client) => client.setQueryData(['books', 4], progress(status)))
      expect(await label()).toBe(expected)
    })

    it('does not trust an old answer that it was not read', async () => {
      open((client) => {
        client.setQueryData(['books', 4], progress('unread'))
        void client.invalidateQueries({ queryKey: ['books', 4] })
      })
      expect(await label()).toBe('Buka')
    })
  })

  it('says that a server does not know it yet', async () => {
    const error = { code: 'not_found', message: 'Tidak ditemukan.' }
    server.use(http.get('*/api/achievements', () => HttpResponse.json({ error }, { status: 404 })))
    open()
    await screen.findByRole('heading', { name: 'Pencapaian belum tersedia' })
    expect(screen.queryByRole('button', { name: 'Coba lagi' })).toBeNull()
  })

  it('leaves out a badge that only a newer server knows', async () => {
    const badge = { id: 'night_owl', earned_on: null, current: 9, target: 10 }
    stored = { ...stored, badges: [...stored.badges, badge], next_badge: 'night_owl' } as never
    open()
    const list = await badges()
    expect(list.getAllByRole('listitem')).toHaveLength(6)
    expect(list.queryByText('Berikutnya')).toBeNull()
  })

  it('has no link for a badge that no single book leads to', async () => {
    stored.next_badge = 'streak_30'
    open()
    const list = await badges()
    expect(list.getAllByText('18 hari lagi')).toHaveLength(2)
    expect(list.queryByRole('link')).toBeNull()
  })

  it('does without a series that could be finished', async () => {
    stored.badges[3] = {
      id: 'series',
      earned_on: null,
      current: 0,
      target: null,
    }
    stored.series = null
    stored.next_badge = null
    open()
    const list = await badges()
    expect(list.queryByText('Berikutnya')).toBeNull()
    expect(list.getByText('Satu seri tamat').parentElement!.textContent).toBe(
      '1seriSatu seri tamat ',
    )
  })

  it('can be tried again', async () => {
    server.use(
      http.get('*/api/achievements', () => new HttpResponse(null, { status: 503 }), { once: true }),
    )
    open()
    await screen.findByRole('heading', { name: 'Pencapaian gagal dimuat' })
    await userEvent.click(screen.getByRole('button', { name: 'Coba lagi' }))
    await badges()
  })
})

describe('the goal', () => {
  const edit = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Ubah target harian' }))
    return within(await screen.findByRole('dialog', { name: 'Target harian' }))
  }
  const save = (dialog: { getByRole: typeof screen.getByRole }) =>
    userEvent.click(dialog.getByRole('button', { name: 'Simpan target' }))
  const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

  it('can be changed with the keyboard, and says what it means', async () => {
    open()
    await screen.findByText(/sampai halaman 94/)
    const dialog = await edit()
    expect(document.activeElement).toBe(dialog.getByRole('radio', { name: '20' }))
    expect(dialog.getByRole('status').textContent).toBe(
      'Dengan 20 halaman sehari, Surat selesai dalam 7 hari.',
    )
    await userEvent.keyboard('{ArrowRight}{Enter}')
    expect(dialog.getByRole('radio', { name: '30' }).getAttribute('aria-checked')).toBe('true')
    expect(dialog.getByRole('status').textContent).toContain('selesai dalam 5 hari')
    await save(dialog)
    await closed()
    expect(updates).toEqual([{ goal: 30 }])
    expect(screen.getByRole('heading', { name: '12 dari 30 halaman hari ini' })).toBeTruthy()
    const button = screen.getByRole('button', { name: 'Ubah target harian' })
    await waitFor(() => expect(document.activeElement).toBe(button))
  })

  it('is not celebrated when it is reached by making it smaller', async () => {
    open()
    const dialog = await edit()
    await userEvent.click(dialog.getByRole('radio', { name: '10' }))
    await save(dialog)
    await closed()
    expect(updates).toEqual([{ goal: 10, goal_celebrated_on: localDay() }])
    expect(screen.getByRole('heading', { name: 'Target hari ini tercapai' })).toBeTruthy()
  })

  it('keeps a celebration that is still to come', async () => {
    stored.pages_today = 25
    open()
    const dialog = await edit()
    await userEvent.click(dialog.getByRole('radio', { name: '10' }))
    await save(dialog)
    await closed()
    expect(updates).toEqual([{ goal: 10 }])
  })

  it('sends nothing when it stays the same', async () => {
    open()
    await save(await edit())
    await closed()
    expect(updates).toEqual([])
  })

  it('stays open with the choice when it could not be saved', async () => {
    const error = { code: 'internal_error', message: 'Gagal menyimpan.' }
    server.use(
      http.patch('*/api/achievements', () => HttpResponse.json({ error }, { status: 500 }), {
        once: true,
      }),
    )
    open()
    const dialog = await edit()
    await userEvent.click(dialog.getByRole('radio', { name: '50' }))
    await save(dialog)
    expect((await dialog.findByRole('alert')).textContent).toBe('Gagal menyimpan.')
    expect(dialog.getByRole('radio', { name: '50' }).getAttribute('aria-checked')).toBe('true')
    await save(dialog)
    await closed()
    expect(updates).toEqual([{ goal: 50 }])
  })
})

describe('without internet', () => {
  const goOffline = () => {
    server.use(http.get('*/api/*', () => HttpResponse.error()))
    onlineManager.setOnline(false)
  }

  it('shows what was known last, and only offers what works', async () => {
    keepAchievements(ME, stored)
    goOffline()
    open()
    const list = await badges()
    expect(screen.getByText('8 lagi. Bacaan offline tetap dihitung.')).toBeTruthy()
    const button = screen.getByRole('button', { name: 'Ubah target harian' })
    expect(button).toHaveProperty('disabled', true)
    expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Mengubah target butuh internet.',
    )
    // The book is not on this device …
    expect(list.queryByRole('link')).toBeNull()
  })

  it.each([
    ['unread', 'Mulai Mercu'],
    ['reading', 'Lanjutkan Mercu'],
  ])('leads to a book that is on this device: %s', async (status, name) => {
    const detail = {
      ...{ id: 4, title: 'Mercu', page_count: 9, authors: [], tags: [], cover_url: null },
      ...{ file_size_bytes: 4, file_sha256: 'a'.repeat(64) },
      progress: { status, page: 1, percentage: 1, client_updated_at: '2026-12-01T00:00:00Z' },
    } as unknown as BookDetail
    await wipe(ME) // the book of the case before
    await writeChunk(await beginBook(ME, detail), new ArrayBuffer(4))
    await refresh(ME)
    keepAchievements(ME, stored)
    goOffline()
    open()
    expect(await (await badges()).findByRole('link', { name })).toBeTruthy()
  })

  it('does not claim to know a book that cannot be looked up', async () => {
    const read = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(() => {
      throw new Error('blocked')
    })
    keepAchievements(ME + 1, stored) // the books of ME are known already
    localStorage.setItem(savedKey(ME + 1), '[4]')
    goOffline()
    open((client) => client.setQueryData(currentUserQuery.queryKey, { id: ME + 1 } as User))
    const list = await badges()
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2)) // tried again with a new connection
    await act(() => new Promise((resolve) => setTimeout(resolve)))
    expect(list.getByRole('link', { name: 'Buka Mercu' })).toBeTruthy()
  })

  it('has the goal that was just saved, although the new answer never came', async () => {
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Ubah target harian' }))
    const dialog = within(await screen.findByRole('dialog'))
    await userEvent.click(dialog.getByRole('radio', { name: '50' }))
    server.use(http.get('*/api/achievements', () => HttpResponse.error()))
    await userEvent.click(dialog.getByRole('button', { name: 'Simpan target' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(keptAchievements(ME)?.goal).toBe(50)
  })

  it('says so when nothing is known, and loads by itself later', async () => {
    goOffline()
    open()
    await screen.findByText('Butuh internet')
    server.resetHandlers()
    server.use(http.get('*/api/achievements', () => HttpResponse.json(stored)))
    act(() => onlineManager.setOnline(true))
    await badges()
  })
})

it('keeps the last answer on the device until the account leaves', async () => {
  open()
  await badges()
  expect(keptAchievements(ME)).toEqual({ ...stored, covered: {}, askedAt: expect.any(Number) as number })
  expect(keptAchievements(ME + 1)).toBeNull()
  await wipe(ME + 1)
  expect(keptAchievements(ME)).toEqual({ ...stored, covered: {}, askedAt: expect.any(Number) as number })
  await wipe(ME, true)
  expect(keptAchievements(ME)).toBeNull()
})

describe('what is kept on the device', () => {
  const KEY = 'agam.achievements'
  type Raw = Record<string, unknown>
  const change = (edit: (answer: Raw) => void) => () => {
    keepAchievements(ME, stored)
    const kept = JSON.parse(localStorage.getItem(KEY)!) as { answer: Raw }
    edit(kept.answer)
    localStorage.setItem(KEY, JSON.stringify(kept))
  }
  const badge = (fields: Raw) =>
    change((answer) => (answer.badges = [{ ...stored.badges[0], ...fields }]))

  it.each<[string, () => void]>([
    ['no JSON', () => localStorage.setItem(KEY, '{')],
    ['null', () => localStorage.setItem(KEY, 'null')],
    [
      'without a version',
      () => localStorage.setItem(KEY, JSON.stringify({ user: ME, answer: stored })),
    ],
    [
      'of another version',
      () => localStorage.setItem(KEY, JSON.stringify({ version: 2, user: ME, answer: stored })),
    ],
    [
      'without an answer',
      () => localStorage.setItem(KEY, JSON.stringify({ version: 1, user: ME })),
    ],
    ['a badge that is null', change((answer) => (answer.badges = [null]))],
    ['a date that is none', badge({ earned_on: 'kemarin' })],
    ['a month that is none', badge({ earned_on: '2026-99-01' })],
    ['a target that is none', badge({ target: 'x' })],
    ['a very long streak', change((answer) => (answer.streak = 1e9))],
    ['a day that is none', change((answer) => (answer.today = 'x'))],
    ['no goal', change((answer) => delete answer.goal)],
    ['covered pages that are none', change((answer) => (answer.covered = { x: null }))],
    ['a short week', change((answer) => (answer.week = ['read']))],
    ['a series without a book', change((answer) => (answer.series = {}))],
  ])('is not used when it is broken: %s', async (_, write) => {
    write()
    expect(keptAchievements(ME)).toBeNull()
    server.use(http.get('*/api/*', () => HttpResponse.error()))
    onlineManager.setOnline(false)
    open()
    await screen.findByText('Butuh internet')
    // Nobody knows whose it is, or it is of this account.
    await wipe(ME)
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('is used without the badges that are not known', () => {
    change((answer) => (answer.badges as Raw[]).push({ ...stored.badges[0], id: 'constructor' }))()
    expect(keptAchievements(ME)).toEqual(stored)
  })
})

describe('what was read here and is not sent yet', () => {
  const read = (...pages: number[]) =>
    addRead(ME, { day: localDay(), book: 6, pages }, localDay())
  const pages = (count: number) =>
    screen.findByRole('heading', { name: `${count} dari 20 halaman hari ini` })
  /** Every number that was on the screen. */
  function watch() {
    const seen: string[] = []
    const observer = new MutationObserver(() => {
      const [text] = /\d\d dari 20 halaman hari ini/.exec(document.body.textContent) ?? []
      if (text && text !== seen.at(-1)) seen.push(text)
    })
    observer.observe(document.body, { subtree: true, childList: true, characterData: true })
    return seen
  }
  const record = (delay: number, status = 204) =>
    http.post('*/api/reading', async ({ request }) => {
      const body = (await request.json()) as { pages: number[] }
      if (status === 204) stored = { ...stored, pages_today: stored.pages_today + body.pages.length }
      await new Promise((resolve) => setTimeout(resolve, delay))
      return new HttpResponse(null, { status })
    })
  afterEach(() => forgetReads(ME))

  it('is added without internet', async () => {
    keepAchievements(ME, stored)
    onlineManager.setOnline(false)
    read(1, 2)
    open()
    await pages(14)
    act(() => read(3))
    await pages(15)
  })

  it('is still counted when the connection is lost before the new answer', async () => {
    stored = { ...stored, pages_today: 0, streak: 0, week: Array(7).fill('none') as Achievements['week'] }
    server.use(record(0))
    let client!: ReturnType<typeof createQueryClient>
    open((created) => (client = created))
    await pages(0)
    server.use(http.get('*/api/achievements', () => HttpResponse.error()))
    read(1, 2)
    addRead(ME, { day: localDay(Date.now() - 86_400_000), book: 6, pages: [9] }, localDay())
    const { sendReads } = await import('@/features/reader/reading/send')
    await act(() => sendReads(client, ME))
    expect(waitingReads(ME)).toEqual([])
    cleanup()

    act(() => onlineManager.setOnline(false))
    open()
    await pages(2)
    expect(screen.getByText('Runtut 2 hari')).toBeTruthy()
  })

  it('does not drop when another window sends it, and takes over the answer that one gets', async () => {
    open()
    await pages(12)
    const seen = watch()
    const key = 'agam.reader.read.1'
    /** What another window writes; here the only sign of it is the event. */
    const elsewhere = (name: string, value: unknown) =>
      act(() => {
        localStorage.setItem(name, JSON.stringify(value))
        window.dispatchEvent(new StorageEvent('storage', { key: name }))
      })
    for (const page of [1, 2, 3]) {
      const sent = Array.from({ length: page - 1 }, (_, index) => index + 1)
      elsewhere(key, { [stored.today]: { 6: { waiting: [page], sent } } })
      await pages(12 + page)
      elsewhere(key, { [stored.today]: { 6: { waiting: [], sent: [...sent, page] } } })
      await pages(12 + page)
    }
    // With one page more from a third device.
    const answer = { ...stored, pages_today: 16, covered: { [stored.today]: { 6: [1, 2, 3] } } }
    elsewhere('agam.achievements', { version: 1, user: ME, answer })
    await pages(16)
    expect(seen.map((text) => parseInt(text))).toEqual([13, 14, 15, 16])
  })

  describe('in two windows', () => {
    const at = (pages_today: number, askedAt: number): Achievements => ({
      ...stored,
      pages_today,
      covered: {},
      askedAt,
    })
    const other = (answer: Achievements) =>
      act(() => {
        localStorage.setItem('agam.achievements', JSON.stringify({ version: 1, user: ME, answer }))
        window.dispatchEvent(new StorageEvent('storage', { key: 'agam.achievements' }))
      })
    const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)))

    it('an answer that was asked for earlier does not replace the newer one there', async () => {
      open()
      await pages(12)
      other(at(4, Date.now() - 5000))
      await settle()
      await pages(12)
      other(at(13, Date.now()))
      await pages(13)
    })

    it('an answer that comes late does not replace the newer one of another window', async () => {
      let release = () => {}
      const held = new Promise<void>((resolve) => (release = resolve))
      let isAsked = false
      server.use(
        http.get('*/api/achievements', async () => {
          isAsked = true
          await held
          return HttpResponse.json({ ...stored, pages_today: 1 })
        }),
      )
      open()
      await waitFor(() => expect(isAsked).toBe(true))
      await act(() => new Promise((resolve) => setTimeout(resolve, 5)))
      other(at(14, Date.now()))
      await pages(14)
      release()
      await settle()
      await pages(14)
      expect(keptAchievements(ME)?.pages_today).toBe(14)
    })

    it('a clock that was set back does not hold up new answers', async () => {
      keepAchievements(ME, at(4, Date.now() + 86_400_000))
      open()
      await pages(12)
      expect(keptAchievements(ME)?.pages_today).toBe(12)
      other(at(4, Date.now() + 86_400_000))
      await pages(4)
      other(at(13, Date.now()))
      await pages(13)
    })
  })

  it('is sent before the numbers are asked for, so that none is counted twice or missing', async () => {
    server.use(record(50))
    keepAchievements(ME, stored)
    read(1, 2)
    const seen = watch()
    open()
    await pages(14)
    expect(waitingReads(ME)).toEqual([])
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
    expect(seen).toEqual(['14 dari 20 halaman hari ini'])
  })

  it('stays the same on the screen while it is sent, and until the new answer is there', async () => {
    let client!: ReturnType<typeof createQueryClient>
    open((created) => (client = created))
    await pages(12)
    const seen = watch()
    act(() => read(1, 2, 3))
    await pages(15)
    server.use(record(30))
    const { sendReads } = await import('@/features/reader/reading/send')
    await act(() => sendReads(client, ME))
    act(() => refreshAchievements(client))
    await waitFor(() => expect(client.isFetching()).toBe(0))
    expect(client.getQueryData<Achievements>(['achievements', localDay()])?.pages_today).toBe(15)
    expect(seen).toEqual(['15 dari 20 halaman hari ini'])
  })

  it('is added when it could not be sent', async () => {
    server.use(record(0, 500))
    read(1, 2)
    open()
    await pages(14)
    expect(waitingReads(ME)).toHaveLength(1)
  })
})
