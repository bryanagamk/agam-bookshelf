import { ApiError } from '@/api/errors'
import type { components } from '@/api/schema'
import type { Position, ProgressQueue } from './queue'

export type Progress = components['schemas']['ReadingProgress']

/** At most one request in this time (PRD §3.C), apart from the one when the reader is left. */
export const SEND_INTERVAL = 5000
/** After a failure without a sign that the connection is back. */
export const RETRY_DELAY = 30_000

const SECOND = 1000

interface ProgressSyncOptions {
  bookId: number
  /** What the server had when the book was opened. */
  initial: Progress
  /** `initial` is only what this device knew: the answer of the server is still to come. */
  late?: Promise<Progress>
  queue: ProgressQueue
  save: (position: Position) => Promise<Progress>
  load: () => Promise<Progress>
  /** Sends without an answer, while the page is being closed. */
  beacon: (position: Position) => void
  /** Whether the browser is still signed in as the user whose position this is. */
  isSameUser: () => Promise<boolean>
  /** The time of the server: the clock of a device can be hours off. */
  now?: () => number
}

/** The server will answer the same next time. */
export function isRefused(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false
  return error.status >= 400 && error.status < 500 && ![401, 403, 408, 429].includes(error.status)
}

/**
 * Saves the reading position of one open book. The newest `client_updated_at` wins on the server,
 * which keeps whole seconds and ignores a write that is not newer than the stored one.
 */
export class ProgressSync {
  readonly #options: ProgressSyncOptions
  /** Newest position without confirmation; the queue holds the same one. */
  #unsaved: Position | null = null
  /** The page the server has. */
  #savedPage: number | null = null
  /** Newest time the server has seen, from this device or another. */
  #lastTime = 0
  /** How often the user has moved to another page. */
  #turned = 0
  #sentAt = -Infinity
  #failed = false
  #sending: Promise<Progress | null> | null = null
  #handedOver: Position | null = null
  #timer: ReturnType<typeof setTimeout> | undefined
  #stopped = false
  /** While `late` is awaited: the newest time known without it. Until then nothing is sent. */
  #after: number | null = null

  constructor(options: ProgressSyncOptions) {
    this.#options = options
    this.#adopt(options.initial)
    // Read without a connection, and opened there again.
    const { after, ...queued } = options.queue.get(options.bookId) ?? {}
    if ('client_updated_at' in queued) this.#unsaved = queued
    if (options.late)
      this.#after = after ?? Math.max(this.#lastTime, Date.parse(this.#unsaved?.client_updated_at ?? '') || 0)
  }

  /** What is here has to wait for the answer to where the book should have opened. */
  get isWaiting(): boolean {
    return this.#after !== null
  }

  /**
   * The answer that came after the book had opened. Gives the page of another device that read on,
   * also when pages were turned here meanwhile: that was done without knowing.
   */
  async opened(): Promise<number | null> {
    const { late, isSameUser } = this.#options
    const state = (await late?.catch(() => null)) ?? null
    if (this.#after === null || this.#stopped) return null
    const isSame = await isSameUser().catch(() => false)
    if (this.#stopped) return null
    return this.#catchUp(isSame ? state : null)
  }

  #catchUp(state: Progress | null): number | null {
    const after = this.#after ?? Infinity
    this.#after = null
    const { queue, bookId } = this.#options
    const unsaved = this.#unsaved
    const time = Date.parse(state?.client_updated_at ?? '') || 0
    if (state && time > after) {
      const shown = unsaved?.page ?? this.#savedPage
      if (unsaved) queue.remove(bookId, unsaved)
      this.#unsaved = null
      this.#adopt(state)
      return state.page === shown ? null : state.page
    }
    if (unsaved) queue.put(bookId, unsaved)
    this.retry()
    return null
  }

  /** The document is open. Only the first time a book is opened counts as reading on. */
  open(page: number, pageCount: number): void {
    if (this.#savedPage === null) this.record(page, pageCount)
  }

  /** The user moved to this page. */
  record(page: number, pageCount: number): void {
    if (this.#stopped || page === (this.#unsaved?.page ?? this.#savedPage)) return
    this.#turned++
    const now = (this.#options.now ?? Date.now)()
    const time = Math.max(Math.floor(now / SECOND) * SECOND, this.#lastTime + SECOND)
    this.#unsaved = {
      page,
      percentage: Math.round((page / pageCount) * 10_000) / 100,
      client_updated_at: new Date(time).toISOString(),
    }
    this.#options.queue.put(this.#options.bookId, {
      ...this.#unsaved,
      ...(this.#after !== null && { after: this.#after }),
    })
    this.#schedule(this.#sentAt + SEND_INTERVAL - Date.now())
  }

  /** The page is being hidden or closed: no time to wait for an answer. */
  handOver(): void {
    if (this.isWaiting || !this.#unsaved || this.#unsaved === this.#handedOver) return
    this.#handedOver = this.#unsaved
    this.#lastTime = Math.max(this.#lastTime, Date.parse(this.#unsaved.client_updated_at))
    this.#options.beacon(this.#unsaved)
  }

  /** The connection is back. */
  retry(): void {
    if (this.#unsaved) this.#schedule(this.#sentAt + SEND_INTERVAL - Date.now())
  }

  /**
   * The user returns to this tab. Another device may have read on meanwhile: gives the page it is
   * at, or null when this one is still the last. Changes nothing when the account has changed: the
   * answer is then about somebody else's position.
   */
  async resume(): Promise<number | null> {
    const { load, isSameUser } = this.#options
    const turned = this.#turned
    const waiting = this.#unsaved
    const shown = waiting?.page ?? this.#savedPage
    const known = Math.max(this.#lastTime, Date.parse(waiting?.client_updated_at ?? '') || 0)
    if (!(await isSameUser()) || this.#stopped) return null
    const state = await load().catch(() => null)
    if (!(await isSameUser()) || this.#stopped) return null
    // Sooner than the answer that was awaited, which may never come over a lost connection.
    if (this.isWaiting) return state && this.#catchUp(state)
    // Read on here while waiting for the answer: then this is the last device again.
    if (!state?.client_updated_at || this.#turned !== turned) {
      this.retry()
      return null
    }
    const elsewhere = Date.parse(state.client_updated_at) > known
    // From before what this device has written since.
    if (Date.parse(state.client_updated_at) < this.#lastTime) {
      this.retry()
      return null
    }
    // The same page: `handOver` has arrived.
    if (waiting && (elsewhere || state.page === waiting.page)) {
      this.#options.queue.remove(this.#options.bookId, waiting)
      this.#unsaved = null
    }
    if (this.#unsaved) {
      this.retry()
      return null
    }
    this.#adopt(state)
    return elsewhere && state.page !== shown ? state.page : null
  }

  /**
   * The reader closes, the app stays. Resolves once the last position was sent; while `isWaiting` it
   * stays in the queue.
   */
  async stop(): Promise<void> {
    this.#stopped = true
    clearTimeout(this.#timer)
    if (this.isWaiting) return
    await this.#sending
    await this.#send()
  }

  #adopt(state: Progress): void {
    this.#savedPage = state.client_updated_at ? state.page : null
    this.#lastTime = Math.max(this.#lastTime, Date.parse(state.client_updated_at ?? '') || 0)
  }

  #schedule(delay: number): void {
    if (this.#stopped || this.isWaiting || this.#sending) return // the next one is planned once that is done
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => void this.#send(), Math.max(0, delay))
  }

  /** The stored state after the write, or null when it did not succeed. */
  #send(): Promise<Progress | null> {
    this.#sending ??= this.#attempt().finally(() => {
      this.#sending = null
      const wait = this.#failed ? RETRY_DELAY : SEND_INTERVAL
      if (this.#unsaved) this.#schedule(this.#sentAt + wait - Date.now())
    })
    return this.#sending
  }

  async #attempt(): Promise<Progress | null> {
    const position = this.#unsaved
    if (!position) return null
    const { bookId, queue, save } = this.#options
    clearTimeout(this.#timer)
    this.#sentAt = Date.now()
    const sentTime = Date.parse(position.client_updated_at)
    this.#lastTime = Math.max(this.#lastTime, sentTime)
    this.#failed = false
    let state: Progress | null = null
    try {
      state = await save(position)
      const storedTime = Date.parse(state.client_updated_at ?? '')
      // It was ahead of the server, which then keeps its own time instead.
      if (state.page === position.page && storedTime < sentTime) this.#lastTime = storedTime
      this.#adopt(state)
    } catch (error) {
      this.#failed = !isRefused(error)
    }
    if (!this.#failed) {
      queue.remove(bookId, position)
      if (this.#unsaved === position) this.#unsaved = null
    }
    return state
  }
}
