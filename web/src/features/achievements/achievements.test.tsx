import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { currentUserQuery, type User } from '@/features/auth/current-user'
import { savedKey } from '@/features/offline/saved'
import { wipe } from '@/features/offline/wipe'
import { server } from '@/mocks/node'
import { keepAchievements, keptAchievements } from './kept'
import { localDay } from './queries'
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
  localStorage.clear()
  server.resetHandlers()
})
afterAll(() => server.close())

function open() {
  const client = createQueryClient()
  client.setQueryData(currentUserQuery.queryKey, {
    id: ME,
    role: 'reader',
  } as User)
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

  it('leads to a book that is on this device', async () => {
    keepAchievements(ME, stored)
    localStorage.setItem(savedKey(ME), '[4]')
    goOffline()
    open()
    expect((await badges()).getByRole('link', { name: 'Mulai Mercu' })).toBeTruthy()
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
  expect(keptAchievements(ME)).toEqual(stored)
  expect(keptAchievements(ME + 1)).toBeNull()
  await wipe(ME + 1)
  expect(keptAchievements(ME)).toEqual(stored)
  await wipe(ME, true)
  expect(keptAchievements(ME)).toBeNull()
})
