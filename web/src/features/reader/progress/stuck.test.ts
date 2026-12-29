import type { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { currentUserQuery, type User } from '@/features/auth/current-user'
import { ProgressSync, SEND_INTERVAL } from './progressSync'
import { progressQueue, timeOf, type Position, type Progress } from './queue'
import { ANSWER_TIMEOUT, load, save, sendQueued } from './send'

/*
 * Requests that are never answered, or late: with the real client, and a server like the one in Go,
 * which takes a write only when its time is newer.
 */
const START = Date.parse('2026-01-05T10:00:00Z')
const [USER, BOOK] = [1, 7]
const MINUTE = 60_000
const NEVER = Infinity

/** How long the next requests take to the server, and their answers back. Without: at once. */
let ways: { method?: string; there?: number; back?: number }[]
let requests: { method: string; at: number; page?: number }[]
/** What the server took, in this order. */
let written: number[]
let stored: Progress
/** At the end of a test, no matter how late it is. */
let connections: number

const wait = (ms: number) =>
  ms === 0 ? undefined : ms === NEVER ? new Promise<never>(() => {}) : new Promise<void>((done) => setTimeout(done, ms))

function take(position: Position): void {
  if (timeOf(position) <= timeOf(stored)) return
  written.push(position.page)
  stored = { ...stored, ...position, status: 'reading' }
}

/** Like the network: what is on its way arrives also when nobody waits for the answer any more. */
async function fakeFetch(request: Request): Promise<Response> {
  const { method, signal } = request
  const body = method === 'PUT' ? ((await request.json()) as Position) : undefined
  requests.push({ method, at: Date.now() - START, page: body?.page })
  const index = ways.findIndex((way) => !way.method || way.method === method)
  const { there = 0, back = 0 } = index < 0 ? {} : ways.splice(index, 1)[0]
  connections++
  const answer = async () => {
    await wait(there)
    if (body) take(body)
    const state = JSON.stringify(stored)
    await wait(back)
    return new Response(state, { headers: { 'Content-Type': 'application/json' } })
  }
  const aborted = new Promise<never>((_, reject) => {
    const abort = () => reject(signal.reason as Error)
    if (signal.aborted) abort()
    signal.addEventListener('abort', abort)
  })
  return Promise.race([answer(), aborted]).finally(() => connections--)
}

const puts = () => requests.filter(({ method }) => method === 'PUT').map(({ page }) => page)
const realImmediate = setImmediate
/** Reading a request and an answer takes real turns of the event loop, which are no time here. */
async function pass(ms: number): Promise<void> {
  const settle = async () => {
    for (let turn = 0; turn < 5; turn++) await new Promise((done) => realImmediate(done))
  }
  await settle()
  for (let left = ms; left > 0; left -= 1000) {
    await vi.advanceTimersByTimeAsync(Math.min(left, 1000))
    await settle()
  }
  await vi.advanceTimersByTimeAsync(0)
  await settle()
}

let client: QueryClient
const queue = progressQueue(USER)

function open() {
  const onElsewhere = vi.fn()
  const sync = new ProgressSync({
    bookId: BOOK,
    initial: stored,
    queue,
    save: (position) => save(client, USER, BOOK, position),
    load: () => load(USER, BOOK),
    beacon: () => {},
    isSameUser: async () => true,
    onElsewhere,
  })
  return { sync, onElsewhere }
}

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers({ now: START })
  // Its own clock is not that of the test.
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(new DOMException('', 'TimeoutError')), ms)
    return controller.signal
  })
  vi.stubGlobal('fetch', fakeFetch)
  client = createQueryClient()
  client.setQueryDefaults(currentUserQuery.queryKey, { gcTime: Infinity }) // here nothing shows it
  client.setQueryData(currentUserQuery.queryKey, { id: USER } as User)
  ways = []
  requests = []
  written = []
  connections = 0
  stored = {
    book_id: BOOK,
    page: 1,
    percentage: 0,
    status: 'unread',
    client_updated_at: null,
    updated_at: null,
  }
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('a position whose request gets no answer', () => {
  it('does not hold up the newest one when it never arrives', async () => {
    const { sync } = open()
    ways = [{ method: 'PUT', there: NEVER }]
    sync.record(2, 100)
    await pass(1000)
    sync.record(3, 100)
    sync.record(4, 100)
    await pass(ANSWER_TIMEOUT)
    expect(written).toEqual([4])
    expect(puts()).toEqual([2, 4])
    expect(queue.books()).toEqual([])
    expect(connections).toBe(0)
  })

  it('does not hold it up either when only the question before it was not answered', async () => {
    const { sync } = open()
    await pass(MINUTE) // what the server said when the book was opened is old by now
    ways = [{ method: 'GET', there: NEVER }]
    sync.record(2, 100)
    await pass(1000)
    sync.record(3, 100)
    await pass(ANSWER_TIMEOUT)
    expect(written).toEqual([3])
    expect(queue.books()).toEqual([])
  })

  it('is not written twice when it had arrived', async () => {
    const { sync, onElsewhere } = open()
    ways = [{ method: 'PUT', back: NEVER }]
    sync.record(2, 100)
    await pass(5 * MINUTE)
    expect(written).toEqual([2])
    // The question told that it is there.
    expect(puts()).toEqual([2])
    expect(queue.books()).toEqual([])
    expect(onElsewhere).not.toHaveBeenCalled()
  })

  it.each([
    ['its answer', { method: 'PUT', back: ANSWER_TIMEOUT + 20_000 }, [2, 5]],
    ['the request itself', { method: 'PUT', there: ANSWER_TIMEOUT + 20_000 }, [5]],
  ])('does not turn the page back when %s comes after the next one', async (_, way, expected) => {
    const { sync, onElsewhere } = open()
    ways = [way]
    sync.record(2, 100)
    await pass(1000)
    sync.record(5, 100)
    await pass(ANSWER_TIMEOUT)
    expect(stored.page).toBe(5)
    await pass(5 * MINUTE)
    expect(written).toEqual(expected)
    expect(stored.page).toBe(5)
    expect(onElsewhere).not.toHaveBeenCalled()
    expect(queue.books()).toEqual([])
    // The page of before is a new move, not the old request.
    sync.record(2, 100)
    await pass(SEND_INTERVAL)
    expect(stored.page).toBe(2)
  })

  it('does not replace what another device wrote since', async () => {
    const { sync, onElsewhere } = open()
    ways = [{ method: 'PUT', there: MINUTE }]
    sync.record(2, 100)
    await pass(10_000)
    take({ page: 40, percentage: 40, client_updated_at: new Date().toISOString() })
    await pass(5 * MINUTE)
    expect(written).toEqual([40])
    expect(onElsewhere).toHaveBeenCalledExactlyOnceWith(40)
    expect(queue.books()).toEqual([])
  })

  it('is tried twice a minute at most, for as long as there is no answer', async () => {
    const { sync } = open()
    ways = Array.from({ length: 1000 }, () => ({ there: NEVER }))
    sync.record(2, 100)
    await pass(10 * MINUTE)
    expect(requests.length).toBeGreaterThan(10)
    expect(requests.length).toBeLessThanOrEqual(21)
    expect(connections).toBe(1)
    expect(queue.get(BOOK)).toMatchObject({ page: 2 })
    ways = []
    await pass(ANSWER_TIMEOUT)
    expect(written).toEqual([2])
    const { length } = requests
    await pass(10 * MINUTE)
    expect(requests).toHaveLength(length)
  })

  it('is waited for on a connection that is slow, but works', async () => {
    const { sync } = open()
    await pass(MINUTE)
    ways = [
      { method: 'GET', there: 12_000, back: 12_000 },
      { method: 'PUT', there: 12_000, back: 12_000 },
    ]
    sync.record(2, 100)
    await pass(5 * MINUTE)
    expect(requests.map(({ method }) => method)).toEqual(['GET', 'PUT'])
    expect(written).toEqual([2])
    expect(queue.books()).toEqual([])
  })

  it('does not keep the reader from sending the last one while it closes', async () => {
    const { sync } = open()
    ways = [{ method: 'PUT', there: NEVER }]
    sync.record(2, 100)
    await pass(1000)
    sync.record(9, 100)
    const isClosed = vi.fn()
    void sync.stop().then(isClosed)
    await pass(ANSWER_TIMEOUT)
    expect(isClosed).toHaveBeenCalled()
    expect(written).toEqual([9])
    expect(queue.books()).toEqual([])
  })

  it('does not hold up what waits for a book that nobody has open', async () => {
    const position = { page: 6, percentage: 6, client_updated_at: new Date().toISOString() }
    queue.put(BOOK, position)
    ways = [{ method: 'GET', there: NEVER }]
    const failed = vi.fn()
    sendQueued(client, USER, BOOK).catch(failed)
    await pass(ANSWER_TIMEOUT)
    expect(failed).toHaveBeenCalledOnce()
    expect(queue.get(BOOK)).toMatchObject({ page: 6 })
    await sendQueued(client, USER, BOOK)
    expect(written).toEqual([6])
  })
})

describe('asking for the position while a book is opened', () => {
  const settled = async (call: Promise<unknown>) => {
    const done = vi.fn()
    call.then(() => done('answered'), () => done('failed'))
    await pass(0)
    return done
  }

  it('ends when nobody waits for it any more, or after the same time', async () => {
    ways = [{ there: NEVER }, { there: NEVER }]
    const reader = new AbortController()
    const left = await settled(load(USER, BOOK, reader.signal))
    const waiting = await settled(load(USER, BOOK, new AbortController().signal))
    reader.abort()
    await pass(0)
    expect(left).toHaveBeenCalledWith('failed')
    await pass(ANSWER_TIMEOUT - 1)
    expect(waiting).not.toHaveBeenCalled()
    await pass(1)
    expect(waiting).toHaveBeenCalledWith('failed')
    expect(connections).toBe(0)
  })
})
