import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/errors'
import { ProgressSync, RETRY_DELAY, SEND_INTERVAL, SURE_FOR } from './progressSync'
import { progressQueue, type Position, type Progress } from './queue'
import { readServerClock, serverNow } from './serverClock'

const START = Date.parse('2026-01-05T10:00:00.700Z')
const BOOK = 7
const iso = (ms: number) => new Date(ms).toISOString()
const offline = () => new ApiError({ status: 0, code: 'network_error', message: 'offline' })

const NEVER_OPENED = {
  book_id: BOOK,
  page: 1,
  percentage: 0,
  status: 'unread',
  client_updated_at: null,
} as unknown as Progress

/** Like the Go server: whole seconds, strictly newer wins, a clock that is ahead is corrected. */
function fakeServer(serverClock = () => Date.now()) {
  let stored = NEVER_OPENED
  const write = (position: Position) => {
    let time = Math.floor(Date.parse(position.client_updated_at) / 1000) * 1000
    if (time > serverClock() + 60_000) time = Math.floor(serverClock() / 1000) * 1000
    if (time > (Date.parse(stored.client_updated_at ?? '') || 0)) {
      stored = { ...stored, ...position, client_updated_at: iso(time) }
    }
    return stored
  }
  const mark = (status: Progress['status'], time: string) => {
    stored = { ...stored, status, client_updated_at: time }
  }
  const reset = () => void (stored = NEVER_OPENED)
  return { write, mark, reset, page: () => stored.page, state: () => stored }
}

function setup(
  server = fakeServer(),
  now = () => Date.now(),
  opening: { initial?: Progress; late?: Promise<Progress> } = {},
) {
  const save = vi.fn(async (position: Position) => server.write(position))
  const load = vi.fn(async () => server.state())
  const beacon = vi.fn((position: Position) => void server.write(position))
  const queue = progressQueue(1)
  const isSameUser = vi.fn(async () => true)
  const onElsewhere = vi.fn()
  const sync = new ProgressSync({
    bookId: BOOK,
    initial: server.state(),
    queue,
    save,
    load,
    beacon,
    isSameUser,
    onElsewhere,
    now,
    ...opening,
  })
  return { sync, save, load, beacon, queue, server, isSameUser, onElsewhere }
}

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers({ now: START })
})
afterEach(() => vi.useRealTimers())

describe('ProgressSync', () => {
  it('sends the first page at once and then at most one request in 5 seconds', async () => {
    const { sync, save, server } = setup()
    const sent: number[] = []
    save.mockImplementation(async (position) => {
      sent.push(Date.now())
      return server.write(position)
    })
    for (let page = 1; page <= 60; page++) {
      sync.record(page, 100)
      await vi.advanceTimersByTimeAsync(400)
    }
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL)
    expect(sent[0]).toBe(START)
    expect(sent.length).toBeGreaterThan(4)
    for (let i = 1; i < sent.length; i++) {
      expect(sent[i] - sent[i - 1]).toBeGreaterThanOrEqual(SEND_INTERVAL)
    }
    expect(server.page()).toBe(60)
  })

  it('sends nothing for the page the server already has', async () => {
    const server = fakeServer()
    server.write({ page: 12, percentage: 12, client_updated_at: iso(START - 60_000) })
    const { sync, save } = setup(server)
    sync.record(12, 100)
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL * 2)
    expect(save).not.toHaveBeenCalled()
  })

  it('keeps a page change within the same second as the last write', async () => {
    const { sync, beacon, server } = setup()
    sync.record(1, 100)
    await vi.advanceTimersByTimeAsync(10)
    sync.record(2, 100)
    sync.handOver()
    expect(beacon).toHaveBeenCalledOnce()
    expect(server.page()).toBe(2)
  })

  it('hands over the same position only once, for both events of a closing tab', () => {
    const { sync, beacon } = setup()
    sync.record(3, 100)
    sync.handOver()
    sync.handOver()
    expect(beacon).toHaveBeenCalledOnce()
  })

  it('writes later than another device whose clock is ahead of this one', async () => {
    const server = fakeServer()
    server.write({ page: 20, percentage: 20, client_updated_at: iso(START + 30_000) })
    const { sync } = setup(server)
    sync.record(21, 100)
    await vi.advanceTimersByTimeAsync(0)
    expect(server.page()).toBe(21)
  })

  it('writes only the first opening of a book, not the page it opens at', async () => {
    const server = fakeServer()
    const first = setup(server)
    first.sync.open(1, 100)
    await vi.advanceTimersByTimeAsync(0)
    expect(first.save).toHaveBeenCalledOnce()

    const again = setup(server)
    // Another device read on, and this one learned that before its document was open.
    server.write({ page: 30, percentage: 30, client_updated_at: iso(START + 20_000) })
    expect(await again.sync.resume()).toBe(30)
    again.sync.open(1, 100)
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL)
    expect(again.save).not.toHaveBeenCalled()
    expect(server.page()).toBe(30)
  })

  it.each([3_600_000, -3_600_000])('uses the clock of the server, here %i ms off', async (off) => {
    const serverClock = () => Date.now() + off
    const server = fakeServer(serverClock)
    const { sync, save, queue } = setup(server, serverClock)
    save.mockRejectedValue(offline())
    sync.record(4, 100)
    await vi.advanceTimersByTimeAsync(60_000)
    // A device with the right clock reads on while this one is offline.
    server.write({ page: 30, percentage: 30, client_updated_at: iso(serverClock()) })
    const left = queue.get(BOOK)!
    expect(server.write(left).page).toBe(30)
  })

  it('goes on when the server replaces a time that is ahead', async () => {
    const server = fakeServer(() => Date.now() - 3_600_000)
    const { sync, save } = setup(server)
    sync.record(1, 100)
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL)
    sync.record(2, 100)
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL)
    expect(save).toHaveBeenCalledTimes(2)
    expect(server.page()).toBe(2)
  })

  it('goes on when the clock is put right after a position that was ahead', async () => {
    let off = 3_600_000
    const { sync, server, queue } = setup(fakeServer(), () => Date.now() + off)
    sync.record(1, 100)
    await vi.advanceTimersByTimeAsync(SURE_FOR)
    off = 0
    sync.record(2, 100)
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL)
    expect(server.page()).toBe(2)
    expect(queue.books()).toEqual([])
  })

  it('keeps the position while offline and sends the newest when back online', async () => {
    const { sync, save, queue, server } = setup()
    save.mockRejectedValue(offline())
    sync.record(4, 100)
    await vi.advanceTimersByTimeAsync(0)
    sync.record(5, 100)
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL)
    expect(queue.get(BOOK)?.page).toBe(5)

    save.mockImplementation(async (position) => server.write(position))
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL)
    sync.retry()
    await vi.advanceTimersByTimeAsync(0)
    expect(server.page()).toBe(5)
    expect(queue.get(BOOK)).toBeUndefined()
  })

  it('tries again by itself after a failure', async () => {
    const { sync, save, server } = setup()
    save.mockRejectedValueOnce(offline())
    sync.record(4, 100)
    await vi.advanceTimersByTimeAsync(RETRY_DELAY - 1)
    expect(save).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(server.page()).toBe(4)
  })

  it('gives up a position that the server refuses', async () => {
    const { sync, save, queue } = setup()
    save.mockRejectedValue(new ApiError({ status: 422, code: 'validation_failed', message: 'x' }))
    sync.record(4, 100)
    await vi.advanceTimersByTimeAsync(RETRY_DELAY * 2)
    expect(save).toHaveBeenCalledTimes(1)
    expect(queue.get(BOOK)).toBeUndefined()
  })

  it('keeps a position when the book is gone, which may be for a while, without asking on', async () => {
    const { sync, save, queue } = setup()
    save.mockRejectedValue(new ApiError({ status: 404, code: 'not_found', message: 'x' }))
    sync.record(4, 100)
    await vi.advanceTimersByTimeAsync(RETRY_DELAY * 3)
    expect(save).toHaveBeenCalledTimes(1)
    expect(queue.get(BOOK)).toMatchObject({ page: 4 })
  })

  it('sends the last position when the reader closes', async () => {
    const { sync, server } = setup()
    sync.record(1, 100)
    await vi.advanceTimersByTimeAsync(100)
    sync.record(9, 100)
    await sync.stop()
    expect(server.page()).toBe(9)
  })

  describe('resume', () => {
    it('gives the page of a device that read on, also over a position not sent here', async () => {
      const { sync, server, save, queue } = setup()
      save.mockRejectedValue(offline())
      sync.record(4, 100)
      await vi.advanceTimersByTimeAsync(0)
      server.write({ page: 30, percentage: 30, client_updated_at: iso(START + 20_000) })
      expect(await sync.resume()).toBe(30)
      expect(queue.get(BOOK)).toBeUndefined()
      expect(await sync.resume()).toBeNull()
    })

    it('stays when this device was the last, without another write', async () => {
      const { sync, save, queue } = setup()
      sync.record(1, 100)
      await vi.advanceTimersByTimeAsync(100)
      sync.record(2, 100)
      sync.handOver()
      expect(await sync.resume()).toBeNull()
      expect(queue.get(BOOK)).toBeUndefined()
      await vi.advanceTimersByTimeAsync(SEND_INTERVAL * 2)
      expect(save).toHaveBeenCalledTimes(1)
    })

    it('sends the position after all when the handover did not arrive', async () => {
      const { sync, beacon, server } = setup()
      sync.record(1, 100)
      await vi.advanceTimersByTimeAsync(100)
      beacon.mockImplementation(() => {})
      sync.record(2, 100)
      sync.handOver()
      expect(await sync.resume()).toBeNull()
      await vi.advanceTimersByTimeAsync(SEND_INTERVAL)
      expect(server.page()).toBe(2)
    })

    it('ignores an answer from before what was written here since', async () => {
      const { sync, server, load } = setup()
      sync.record(1, 100)
      await vi.advanceTimersByTimeAsync(0)
      const old = server.state()
      let answer: (state: Progress) => void = () => {}
      load.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      await vi.advanceTimersByTimeAsync(SEND_INTERVAL)
      sync.record(8, 100)
      const resumed = sync.resume()
      await vi.advanceTimersByTimeAsync(SEND_INTERVAL)
      expect(server.page()).toBe(8)
      answer(old)
      expect(await resumed).toBeNull()
      // Still knows that the server has page 8: going back to page 1 is a change.
      sync.record(1, 100)
      await vi.advanceTimersByTimeAsync(SEND_INTERVAL)
      expect(server.page()).toBe(1)
    })

    it.each([
      ['before it asks', [false]],
      ['while it waits for the answer', [true, false]],
    ])('changes nothing when the account changed %s', async (_, answers) => {
      const { sync, server, save, queue, isSameUser } = setup()
      save.mockRejectedValue(offline())
      sync.record(4, 100)
      await vi.advanceTimersByTimeAsync(0)
      server.write({ page: 77, percentage: 77, client_updated_at: iso(START + 20_000) })
      answers.forEach((answer) => isSameUser.mockResolvedValueOnce(answer))
      expect(await sync.resume()).toBeNull()
      expect(queue.get(BOOK)?.page).toBe(4)
    })

    it('moves the reader also when the user turned the page meanwhile', async () => {
      const { sync, server } = setup()
      sync.record(1, 100)
      await vi.advanceTimersByTimeAsync(0)
      server.write({ page: 30, percentage: 30, client_updated_at: iso(START + 20_000) })
      const resumed = sync.resume()
      sync.record(2, 100)
      expect(await resumed).toBe(30)
      await vi.advanceTimersByTimeAsync(SEND_INTERVAL * 2)
      expect(server.page()).toBe(30)
    })
  })

  it('asks again before it sends, when the first question is never answered', async () => {
    const server = fakeServer()
    server.write({ page: 87, percentage: 87, client_updated_at: iso(START - 60_000) })
    const initial = server.state()
    server.write({ page: 5, percentage: 5, client_updated_at: iso(START - 30_000) })
    const late = new Promise<never>(() => {})
    const { sync, save, queue, onElsewhere } = setup(server, undefined, { initial, late })
    sync.record(88, 100)
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL * 2)
    expect(onElsewhere).toHaveBeenCalledExactlyOnceWith(5)
    expect(save).not.toHaveBeenCalled()
    expect(queue.books()).toEqual([])
    sync.record(6, 100)
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL)
    expect(server.page()).toBe(6)
  })

  it('asks before it sends once the last answer is old, and only then', async () => {
    const { sync, load, onElsewhere, server } = setup()
    for (let page = 1; page <= 10; page++) {
      sync.record(page, 100)
      await vi.advanceTimersByTimeAsync(SEND_INTERVAL)
    }
    expect(load).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(SURE_FOR)
    server.write({ page: 30, percentage: 30, client_updated_at: iso(Date.now()) })
    sync.record(11, 100)
    await vi.advanceTimersByTimeAsync(0)
    expect(onElsewhere).toHaveBeenCalledExactlyOnceWith(30)
    expect(server.page()).toBe(30)
  })

  it('does not go back because the book was marked as finished', async () => {
    const { sync, onElsewhere, server } = setup()
    sync.record(4, 100)
    await vi.advanceTimersByTimeAsync(SURE_FOR)
    // The server takes the time of that as well.
    server.mark('finished', iso(Date.now() + 5000))
    sync.record(5, 100)
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL)
    expect(server.page()).toBe(5)
    expect(onElsewhere).not.toHaveBeenCalled()
  })

  it('sends again after the server was restored from an older backup', async () => {
    const { sync, server, queue } = setup()
    sync.record(4, 100)
    await vi.advanceTimersByTimeAsync(0)
    server.reset()
    await vi.advanceTimersByTimeAsync(SURE_FOR)
    sync.record(5, 100)
    await vi.advanceTimersByTimeAsync(0)
    expect(server.page()).toBe(5)
    expect(queue.books()).toEqual([])
  })
})

describe('progressQueue', () => {
  const position = { page: 3, percentage: 3, client_updated_at: iso(START) }

  it('is separate per user', () => {
    progressQueue(1).put(BOOK, position)
    expect(progressQueue(2).get(BOOK)).toBeUndefined()
    expect(progressQueue(1).books()).toEqual([BOOK])
  })

  it('does not remove a newer position', () => {
    const queue = progressQueue(1)
    queue.put(BOOK, { ...position, page: 4 })
    queue.remove(BOOK, position)
    expect(queue.get(BOOK)?.page).toBe(4)
  })

  it('ignores damaged storage', () => {
    localStorage.setItem('agam.reader.progress.1', '{"7":{"page":"x"},"8":null}')
    expect(progressQueue(1).books()).toEqual([])
    localStorage.setItem('agam.reader.progress.1', '{')
    expect(progressQueue(1).books()).toEqual([])
  })
})

describe('serverNow', () => {
  const answer = (time: number) =>
    new Response(null, { headers: { Date: new Date(time).toUTCString() } })

  it('follows the Date header, but not for differences that are only the way of the answer', () => {
    readServerClock(answer(START + 3_600_000), START - 200)
    expect(Math.abs(serverNow() - START - 3_600_000)).toBeLessThan(1000)
    readServerClock(new Response(), START)
    expect(serverNow()).toBeGreaterThan(START + 3_500_000)
    readServerClock(answer(START - 1000), START)
    expect(serverNow()).toBe(START)
    // Twenty seconds on its way: the clock is still right.
    readServerClock(answer(START - 20_000), START - 20_000)
    expect(serverNow()).toBe(START)
  })
})
