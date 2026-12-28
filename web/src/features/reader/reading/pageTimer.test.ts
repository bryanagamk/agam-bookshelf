import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localDay } from '../progress/serverClock'
import { PageTimer } from './pageTimer'

/** Local time, like the day that counts. */
const START = new Date(2026, 11, 26, 20, 0).getTime()

let read: string[]
let timer: PageTimer
const open = (first: number, now = START) => {
  vi.setSystemTime(now)
  read = []
  timer = new PageTimer({
    day: () => localDay(Date.now()),
    onRead: (day, page) => read.push(`${day.slice(-2)}/${page}`),
  })
  timer.show([first])
}
/** The user looks at these pages, and does something at the end. */
const stay = (seconds: number) => {
  vi.advanceTimersByTime(seconds * 1000)
  timer.active()
}
const turnTo = (page: number, seconds: number) => {
  timer.active()
  timer.show([page])
  stay(seconds)
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  timer.pause()
  expect(vi.getTimerCount(), 'nothing runs when the book is closed').toBe(0)
  vi.useRealTimers()
})

describe('the cases of §5.1', () => {
  it('counts the page the book opens on and all that follow', () => {
    open(86)
    stay(40)
    for (let page = 87; page <= 97; page++) turnTo(page, 40)
    expect(read).toEqual(Array.from({ length: 12 }, (_, index) => `26/${86 + index}`))
  })

  it('needs 20 seconds for the first page and 10 for the next, not less', () => {
    open(86)
    stay(19)
    expect(read).toEqual([])
    stay(1)
    expect(read).toEqual(['26/86'])
    turnTo(87, 9)
    expect(read).toHaveLength(1)
    stay(1)
    expect(read).toEqual(['26/86', '26/87'])
  })

  it('counts nothing for a look of 8 seconds', () => {
    open(1)
    stay(8)
    timer.show([])
    stay(60)
    expect(read).toEqual([])
  })

  it('counts nothing of a jump that is left after 5 seconds', () => {
    open(10)
    stay(20)
    turnTo(150, 5)
    timer.show([])
    stay(30)
    expect(read).toEqual(['26/10'])
  })

  it('counts only the page of a jump that is read, not those in between', () => {
    open(10)
    stay(3)
    turnTo(150, 60)
    expect(read).toEqual(['26/150'])
  })

  it('counts nothing for 50 pages in 30 seconds', () => {
    open(1)
    for (let page = 2; page <= 50; page++) turnTo(page, 0.6)
    expect(read).toEqual([])
  })

  it('counts a page once a day, however often it is opened again', () => {
    open(10)
    stay(40)
    turnTo(11, 40)
    turnTo(10, 40)
    turnTo(11, 40)
    expect(read).toEqual(['26/10', '26/11'])
  })

  it('counts the same page again on another day', () => {
    open(97)
    stay(25)
    turnTo(97, 86_400)
    timer.active()
    stay(25)
    expect(read).toEqual(['26/97', '27/97'])
  })

  it('counts nothing for the new day on a laptop that is left open overnight', () => {
    open(97, new Date(2026, 11, 26, 23, 0).getTime())
    vi.advanceTimersByTime(10 * 3_600_000)
    expect(read).toEqual(['26/97'])
    expect(vi.getTimerCount()).toBe(0)
  })
})

it('adds up the time of a page that is left and opened again', () => {
  open(5)
  stay(12)
  turnTo(6, 3)
  turnTo(5, 8)
  expect(read).toEqual(['26/5'])
})

it('shares the time between the pages that are shown together', () => {
  open(1)
  stay(20)
  timer.show([2, 3, 4])
  stay(29)
  expect(read).toEqual(['26/1'])
  stay(1)
  expect(read).toEqual(['26/1', '26/2', '26/3', '26/4'])
})

it('gives nothing for 20 small pages in the time of one', () => {
  open(1)
  timer.show(Array.from({ length: 20 }, (_, index) => index + 1))
  stay(50)
  stay(50)
  expect(read).toEqual([])
})

describe('nobody is reading', () => {
  it('while the tab is hidden', () => {
    open(1)
    stay(15)
    timer.pause()
    vi.advanceTimersByTime(600_000)
    expect(read).toEqual([])
    timer.resume()
    vi.advanceTimersByTime(4000)
    expect(read).toEqual([])
    vi.advanceTimersByTime(1000)
    expect(read).toEqual(['26/1'])
  })

  it('60 seconds after the last sign of the user, also when the pages turn by themselves', () => {
    open(1)
    timer.show([1, 2, 3, 4, 5, 6])
    vi.advanceTimersByTime(3_600_000)
    expect(read).toEqual([])
    timer.show([7])
    vi.advanceTimersByTime(3_600_000)
    expect(read).toEqual([])
    // The time from before is kept.
    timer.show([1, 2, 3, 4, 5, 6])
    stay(0)
    stay(59)
    stay(2)
    expect(read).toEqual([1, 2, 3, 4, 5, 6].map((page) => `26/${page}`))
  })

  it('while the device sleeps with the tab in front', () => {
    open(1)
    stay(5)
    vi.setSystemTime(Date.now() + 8 * 3_600_000)
    vi.advanceTimersByTime(5000)
    expect(read).toEqual([])
    timer.active()
    vi.advanceTimersByTime(5000)
    expect(read).toEqual([])
  })
})

it('splits what is read around midnight between both days', () => {
  open(1, new Date(2026, 11, 26, 23, 59, 0).getTime())
  stay(20)
  turnTo(2, 30)
  turnTo(3, 9) // until 23:59:59
  turnTo(3, 9)
  expect(read).toEqual(['26/1', '26/2'])
  stay(3)
  // The page before was read, although yesterday.
  expect(read).toEqual(['26/1', '26/2', '27/3'])
  turnTo(2, 12)
  expect(read.at(-1)).toBe('27/2')
})

it('goes on when the clock of the device is put back or forward', () => {
  open(1)
  stay(15)
  vi.setSystemTime(Date.now() - 3_600_000)
  stay(1)
  stay(6)
  expect(read).toEqual(['26/1'])
  vi.setSystemTime(Date.now() + 1_800_000)
  turnTo(2, 12)
  expect(read).toEqual(['26/1', '26/2'])
})

it('has no timer running for pages that are counted', () => {
  open(1)
  expect(vi.getTimerCount()).toBe(1)
  stay(25)
  expect(vi.getTimerCount()).toBe(0)
  for (let i = 0; i < 100; i++) stay(1)
  expect(vi.getTimerCount()).toBe(0)
})
