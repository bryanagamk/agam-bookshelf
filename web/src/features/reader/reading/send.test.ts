import { onlineManager } from '@tanstack/react-query'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { currentUserQuery, type User } from '@/features/auth/current-user'
import { pendingTotal, readKey } from '@/lib/pending'
import { waitingReads } from '@/lib/read-pages'
import { addRead, forgetCovered, forgetReads, sentReads, unsentReads } from '@/lib/read-queue'
import { server } from '@/mocks/node'
import { localDay, readServerClock, serverNow } from '../progress/serverClock'
import { sendReads, sendReadsNow } from './send'

const [BUDI, SITI] = [1, 2]
const HOUR = 3_600_000
const DAY = 24 * HOUR
const NOW = new Date(2026, 11, 26, 20, 0).getTime()

/** How far the clock of this device is ahead of the server's. */
let ahead: number
/** Like the server: a set of pages per day and book. */
let stored: Map<string, Set<number>>
let requests: string[]
/** What to answer instead, once each. */
let answers: ((body: Body) => Response | Promise<Response> | undefined)[]
interface Body {
  book_id: number
  day: string
  pages: number[]
}

const invalid = (field: string) =>
  HttpResponse.json(
    { error: { code: 'validation_failed', message: 'x', details: { fields: { [field]: 'x' } } } },
    { status: 422 },
  )
const status = (code: number) => () => new HttpResponse(null, { status: code })
const day = (daysAgo: number) => localDay(NOW - daysAgo * DAY)
const read = (book: number, pages: number[], on = localDay(), user = BUDI) => {
  for (const page of pages) addRead(user, { day: on, book, pages: [page] }, localDay())
}
const kept = () =>
  JSON.stringify([...stored].sort().map(([key, pages]) => `${key}: ${[...pages].join()}`))
const waiting = (user = BUDI) =>
  waitingReads(user).map(({ day, book, pages }) => `${day}/${book}: ${pages.join()}`)

function signIn(id = BUDI) {
  const client = createQueryClient()
  client.setQueryData(currentUserQuery.queryKey, { id, display_name: `User ${id}` } as User)
  return client
}
const send = () => sendReads(signIn(), BUDI)

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  ahead = 0
  stored = new Map()
  requests = []
  answers = []
  server.use(
    http.post('*/api/reading', async ({ request }) => {
      const body = (await request.json()) as Body
      requests.push(`${body.day}/${body.book_id}: ${body.pages.join()}`)
      const headers = { Date: new Date(Date.now() - ahead).toUTCString() }
      const other = await answers.shift()?.(body)
      if (other) {
        if (!other.headers.has('Date')) other.headers.set('Date', headers.Date)
        return other
      }
      const utc = (ms: number) => new Date(Date.now() - ahead + ms).toISOString().slice(0, 10)
      if (body.day < utc(-90 * DAY) || body.day > utc(14 * HOUR)) {
        const refusal = invalid('day')
        refusal.headers.set('Date', headers.Date)
        return refusal
      }
      const key = `${body.day}/${body.book_id}`
      stored.set(key, new Set([...(stored.get(key) ?? []), ...body.pages]))
      return new HttpResponse(null, { status: 204, headers })
    }),
  )
})
afterEach(() => {
  onlineManager.setOnline(true)
  readServerClock(new Response(null, { headers: { Date: new Date().toUTCString() } }), Date.now())
  forgetReads(BUDI)
  forgetReads(SITI)
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.clear()
  server.resetHandlers()
})
afterAll(() => server.close())

it('sends each page once, and not again when it is read again the same day', async () => {
  read(6, [82, 83])
  expect(await send()).toBe(true)
  expect(await send()).toBe(false)
  read(6, [83, 84])
  await send()
  expect(requests).toEqual([`${day(0)}/6: 82,83`, `${day(0)}/6: 84`])
  expect(localStorage.getItem(readKey(BUDI))).toBe(
    JSON.stringify({ [day(0)]: { 6: { waiting: [], sent: [82, 83, 84] } } }),
  )
})

it('puts what was read on several days without a connection on those days', async () => {
  onlineManager.setOnline(false)
  read(6, [1, 2], day(5))
  read(6, [2, 3], day(4))
  read(9, [1], day(3))
  expect(await send()).toBe(false)
  expect(requests).toEqual([])
  onlineManager.setOnline(true)
  expect(await send()).toBe(true)
  expect(kept()).toBe(
    JSON.stringify([`${day(5)}/6: 1,2`, `${day(4)}/6: 2,3`, `${day(3)}/9: 1`]),
  )
  // Of past days nothing is kept, once an answer about achievements has them.
  forgetCovered(BUDI, sentReads(BUDI), day(0))
  expect(localStorage.getItem(readKey(BUDI))).toBeNull()
})

it('sends at most 500 pages at once', async () => {
  read(6, [1])
  localStorage.setItem(
    readKey(BUDI),
    JSON.stringify({
      [day(1)]: { 6: { waiting: Array.from({ length: 1100 }, (_, i) => i + 1), sent: [] } },
    }),
  )
  await send()
  expect(requests).toHaveLength(3)
  expect(stored.get(`${day(1)}/6`)?.size).toBe(1100)
  expect(waiting()).toEqual([])
})

it('keeps a page that is read while the others are being sent', async () => {
  read(6, [1])
  answers = [() => void read(6, [2])]
  await send()
  expect(kept()).toBe(JSON.stringify([`${day(0)}/6: 1`]))
  expect(waiting()).toEqual([`${day(0)}/6: 2`])
})

it('sends again what may have arrived, which changes nothing', async () => {
  read(6, [1, 2])
  answers = [
    ({ day, book_id, pages }) => {
      stored.set(`${day}/${book_id}`, new Set(pages))
      return HttpResponse.error() as Response
    },
  ]
  expect(await send()).toBe(false)
  expect(waiting()).toHaveLength(1)
  await send()
  expect(kept()).toBe(JSON.stringify([`${day(0)}/6: 1,2`]))
  expect(waiting()).toEqual([])
})

it('goes one after the other when several tabs send', async () => {
  read(6, [1, 2])
  expect(await Promise.all([send(), send(), send()])).toEqual([true, false, false])
  expect(requests).toHaveLength(1)
})

it('restores a page that another tab has overwritten at the same moment', async () => {
  vi.useFakeTimers({ now: NOW })
  read(6, [1])
  const old = localStorage.getItem(readKey(BUDI))!
  read(6, [2])
  localStorage.setItem(readKey(BUDI), old)
  expect(waiting()).toEqual([`${day(0)}/6: 1`])
  await vi.advanceTimersByTimeAsync(300)
  expect(waiting()).toEqual([`${day(0)}/6: 1,2`])
})

describe('an answer that is no success', () => {
  const both = () => {
    read(6, [1], day(1))
    read(7, [1])
  }

  it.each([401, 403, 408, 429, 502, 503])('%i keeps everything and stops', async (code) => {
    both()
    answers = [status(code)]
    expect(await send()).toBe(false)
    expect(requests).toHaveLength(1)
    expect(waiting()).toHaveLength(2)
    expect(await send()).toBe(true)
    expect(waiting()).toEqual([])
  })

  it('500 keeps that book, and does not hold up the others', async () => {
    both()
    answers = [status(500)]
    expect(await send()).toBe(true)
    expect(waiting()).toEqual([`${day(1)}/6: 1`])
    await send()
    expect(stored.size).toBe(2)
  })

  it.each([
    ['400', status(400)],
    ['413', status(413)],
    ['415', status(415)],
    ['422 for the pages', () => invalid('pages')],
  ])('%s drops only what was refused', async (_, answer) => {
    both()
    answers = [answer]
    expect(await send()).toBe(true)
    expect(kept()).toBe(JSON.stringify([`${day(0)}/7: 1`]))
    expect(waiting()).toEqual([])
  })

  it('404 is an older server: keeps everything, and asks again an hour later', async () => {
    both()
    answers = [status(404)]
    expect(await send()).toBe(false)
    vi.setSystemTime(NOW + HOUR - 1000)
    expect(await send()).toBe(false)
    expect(requests).toHaveLength(1)
    vi.setSystemTime(NOW + HOUR)
    expect(await send()).toBe(true)
    expect(waiting()).toEqual([])
  })
})

describe('the clock of this device', () => {
  it('is ahead and was never corrected: the pages are of today', async () => {
    ahead = 3 * DAY
    vi.setSystemTime(NOW + ahead)
    read(6, [1, 2])
    read(7, [5])
    expect(waiting()[0]).toContain(day(-3))
    await send()
    expect(kept()).toBe(JSON.stringify([`${day(0)}/6: 1,2`, `${day(0)}/7: 5`]))
    expect(waiting()).toEqual([])
    // From now on it is known.
    read(6, [1, 3])
    expect(waiting()).toEqual([`${day(0)}/6: 3`])
  })

  it('is ahead, and the answer took too long to tell the time: waits for the next one', async () => {
    ahead = 3 * DAY
    vi.setSystemTime(NOW + ahead)
    read(6, [1])
    answers = [
      () => {
        vi.setSystemTime(Date.now() + 10_000)
        return invalid('day')
      },
    ]
    expect(await send()).toBe(false)
    expect(waiting()).toEqual([`${day(-3)}/6: 1`])
    await send()
    expect(kept()).toBe(JSON.stringify([`${day(0)}/6: 1`]))
  })

  it('is remembered for when the app opens again without a connection', async () => {
    const answer = new Response(null, { headers: { Date: new Date(NOW).toUTCString() } })
    vi.setSystemTime(NOW + 5 * DAY)
    readServerClock(answer, Date.now())
    vi.resetModules()
    const reopened = await import('../progress/serverClock')
    expect(reopened.localDay()).toBe(day(0))
    expect(Math.abs(reopened.serverNow() - NOW)).toBeLessThan(1000)
    // Put right by the user, and online again.
    vi.setSystemTime(NOW)
    reopened.readServerClock(answer, Date.now())
    vi.resetModules()
    expect((await import('../progress/serverClock')).serverNow()).toBe(NOW)
    expect(serverNow()).not.toBe(NOW)
  })

  it('is far behind: what is older than 90 days for the server is dropped', async () => {
    read(6, [1], day(200))
    read(6, [2], day(89))
    await send()
    expect(kept()).toBe(JSON.stringify([`${day(89)}/6: 2`]))
    expect(waiting()).toEqual([])
  })
})

describe('storage', () => {
  it.each(['full', 'blocked'])('that is %s: works for as long as the tab is open', async (kind) => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('no', 'QuotaExceededError')
    })
    if (kind === 'blocked')
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new DOMException('no', 'SecurityError')
      })
    read(6, [1, 2])
    expect(waiting()).toEqual([`${day(0)}/6: 1,2`])
    expect(pendingTotal(BUDI).changes).toBe(1)
    await send()
    expect(kept()).toBe(JSON.stringify([`${day(0)}/6: 1,2`]))
    expect(waiting()).toEqual([])
    read(6, [2])
    expect(waiting()).toEqual([])
  })

  it('with room again takes what was only in memory, next to what was there', () => {
    read(6, [1])
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('no', 'QuotaExceededError')
    })
    read(6, [2])
    full.mockRestore()
    read(6, [3])
    expect(JSON.parse(localStorage.getItem(readKey(BUDI))!)).toEqual({
      [day(0)]: { 6: { waiting: [1, 2, 3], sent: [] } },
    })
  })

  it.each([
    ['no JSON', '{'],
    ['another type', '[1]'],
    [
      'broken entries',
      JSON.stringify({
        x: { 6: { waiting: [1] } },
        '2026-12-25': { 6: null, y: { waiting: [1] }, 7: { waiting: ['a', -1, 1.5] } },
      }),
    ],
  ])('that is damaged (%s) does not hold up the rest', async (_, raw) => {
    localStorage.setItem(readKey(BUDI), raw)
    expect(waiting()).toEqual([])
    read(6, [1])
    await send()
    expect(kept()).toBe(JSON.stringify([`${day(0)}/6: 1`]))
  })
})

describe('accounts', () => {
  it('never sends what somebody else has read', async () => {
    read(6, [1], day(0), SITI)
    read(6, [2])
    expect(await sendReads(signIn(), SITI)).toBe(false)
    expect(requests).toEqual([])
    expect(waiting(SITI)).toEqual([`${day(0)}/6: 1`])
  })

  it('stops when the account changes on the way', async () => {
    const client = signIn()
    read(6, [1], day(1))
    read(6, [2])
    answers = [
      () => {
        client.setQueryData(currentUserQuery.queryKey, { id: SITI } as User)
        return undefined
      },
    ]
    await sendReadsNow(client, BUDI)
    expect(requests).toHaveLength(1)
    expect(waiting()).toEqual([`${day(0)}/6: 2`])
  })
})

it('counts what the last answer about achievements did not have, until the next one', async () => {
  let covered = sentReads(BUDI)
  const count = () => new Map(JSON.parse(unsentReads(BUDI, covered)) as [string, number][])
  read(6, [1, 2])
  read(7, [1])
  read(6, [1], day(1))
  expect(count()).toEqual(new Map([[day(0), 3], [day(1), 1]]))
  await send() // the last answer was asked for before this
  expect(count()).toEqual(new Map([[day(0), 3], [day(1), 1]]))
  covered = sentReads(BUDI)
  expect(count()).toEqual(new Map())
  // Of other days nothing has to be remembered then; of today, what must not be counted again.
  forgetCovered(BUDI, covered, day(0))
  expect(sentReads(BUDI)).toEqual({ [day(0)]: { 6: [1, 2], 7: [1] } })
  expect(count()).toEqual(new Map())
})
