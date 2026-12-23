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
  queue: ProgressQueue
  save: (position: Position) => Promise<Progress>
  load: () => Promise<Progress>
  /** Sends without an answer, while the page is being closed. */
  beacon: (position: Position) => void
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
  /** Correction for a clock that is ahead: the server replaces such times by its own. */
  #clockOffset = 0
  #sentAt = -Infinity
  #failed = false
  #sending: Promise<Progress | null> | null = null
  #handedOver: Position | null = null
  #timer: ReturnType<typeof setTimeout> | undefined
  #stopped = false

  constructor(options: ProgressSyncOptions) {
    this.#options = options
    this.#adopt(options.initial)
  }

  /** The reader shows this page. */
  record(page: number, pageCount: number): void {
    if (this.#stopped || page === (this.#unsaved?.page ?? this.#savedPage)) return
    const now = Date.now() + this.#clockOffset
    const time = Math.max(Math.floor(now / SECOND) * SECOND, this.#lastTime + SECOND)
    this.#unsaved = {
      page,
      percentage: Math.round((page / pageCount) * 10_000) / 100,
      client_updated_at: new Date(time).toISOString(),
    }
    this.#options.queue.put(this.#options.bookId, this.#unsaved)
    this.#schedule(this.#sentAt + SEND_INTERVAL - Date.now())
  }

  /** The page is being hidden or closed: no time to wait for an answer. */
  handOver(): void {
    if (!this.#unsaved || this.#unsaved === this.#handedOver) return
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
   * at, or null when this one is still the last.
   */
  async resume(): Promise<number | null> {
    const waiting = this.#unsaved
    const shown = waiting?.page ?? this.#savedPage
    const known = Math.max(this.#lastTime, Date.parse(waiting?.client_updated_at ?? '') || 0)
    const state = await this.#options.load().catch(() => null)
    if (this.#stopped) return null
    // Read on here while waiting for the answer: then this is the last device again.
    if (!state?.client_updated_at || this.#unsaved !== waiting) {
      this.retry()
      return null
    }
    const elsewhere = Date.parse(state.client_updated_at) > known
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

  /** The reader closes, the app stays. Resolves once the last position was sent. */
  async stop(): Promise<void> {
    this.#stopped = true
    clearTimeout(this.#timer)
    await this.#sending
    await this.#send()
  }

  #adopt(state: Progress): void {
    this.#savedPage = state.client_updated_at ? state.page : null
    this.#lastTime = Math.max(this.#lastTime, Date.parse(state.client_updated_at ?? '') || 0)
  }

  #schedule(delay: number): void {
    if (this.#stopped || this.#sending) return // the next one is planned once that is done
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
      if (state.page === position.page && storedTime < sentTime) {
        this.#clockOffset += storedTime - sentTime
        this.#lastTime = storedTime
      }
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
