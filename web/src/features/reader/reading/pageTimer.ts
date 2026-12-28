/*
 * When a page counts as read (§5.1 of docs/rancangan-pencapaian.md).
 */
export const READ_AFTER = 10_000
/** When the page before was not read since the book was opened: the first one, and after a jump. */
export const FIRST_READ_AFTER = 20_000
/** Without a sign of the user the book may have been left open. */
export const IDLE_AFTER = 60_000

const TICK = 1000
/** More time than this between two ticks was not spent reading: the device slept. */
const MAX_STEP = 2 * TICK
/** Sums of shared time are not exact. */
const ROUNDING = 1

interface PageTimerOptions {
  /** The date where the user is, by the clock of the server. */
  day: () => string
  onRead: (day: string, page: number) => void
}

/**
 * Adds up how long each page of one open book is shown. Ticks only while there is something to wait
 * for, so nearly always it does nothing.
 */
export class PageTimer {
  readonly #options: PageTimerOptions
  #shown: readonly number[] = []
  /** Milliseconds per page, today. */
  #spent = new Map<number, number>()
  /** Today. */
  #counted = new Set<number>()
  /** Since the book was opened. */
  readonly #read = new Set<number>()
  #day: string
  #settledAt = 0
  /** Opening a book is a sign of the user as well. */
  #activeAt = Date.now()
  #isPaused = false
  #ticks: ReturnType<typeof setInterval> | undefined

  constructor(options: PageTimerOptions) {
    this.#options = options
    this.#day = options.day()
  }

  /** The pages on the screen, in ascending order. */
  show(pages: readonly number[]): void {
    this.#settle()
    this.#shown = pages
    this.#plan()
  }

  /** The user did something. Called for every movement of the mouse. */
  active(): void {
    const now = Date.now()
    if (now >= this.#activeAt && now - this.#activeAt < TICK) return
    this.#settle()
    this.#activeAt = now
    this.#plan()
  }

  /** The tab is hidden. */
  pause(): void {
    this.#settle()
    this.#isPaused = true
    this.#plan()
  }

  resume(): void {
    this.#isPaused = false
    this.#activeAt = Date.now()
    this.#plan()
  }

  #settle(): void {
    if (this.#ticks === undefined) return
    const now = Date.now()
    const until = Math.min(now, this.#activeAt + IDLE_AFTER)
    const step = Math.min(Math.max(until - this.#settledAt, 0), MAX_STEP)
    this.#settledAt = now
    if (this.#isNewDay()) return
    for (const page of this.#shown) {
      const spent = (this.#spent.get(page) ?? 0) + step / this.#shown.length
      this.#spent.set(page, spent)
      const needed = this.#read.has(page - 1) ? READ_AFTER : FIRST_READ_AFTER
      if (this.#counted.has(page) || spent + ROUNDING < needed) continue
      this.#counted.add(page)
      this.#read.add(page)
      this.#options.onRead(this.#day, page)
    }
  }

  #isNewDay(): boolean {
    const day = this.#options.day()
    if (day === this.#day) return false
    this.#day = day
    this.#spent.clear()
    this.#counted.clear()
    return true
  }

  #plan(): void {
    this.#isNewDay()
    const now = Date.now()
    // The clock of the device was put back.
    if (now < this.#activeAt) this.#activeAt = now
    const isWaiting =
      !this.#isPaused &&
      now - this.#activeAt < IDLE_AFTER &&
      this.#shown.some((page) => !this.#counted.has(page))
    if (!isWaiting) {
      clearInterval(this.#ticks)
      this.#ticks = undefined
    } else if (this.#ticks === undefined) {
      this.#settledAt = now
      this.#ticks = setInterval(() => {
        this.#settle()
        this.#plan()
      }, TICK)
    }
  }
}
