import {
  deliver,
  isMissing,
  isRefused,
  isUpToDate,
  judge,
  leave,
  remember,
  seenBy,
  take,
  turnOf,
  type Verdict,
} from './deliver'
import {
  asStored,
  timeOf,
  type Position,
  type Progress,
  type ProgressQueue,
  type QueuedPosition,
  type Stored,
} from './queue'

/** At most one request in this time (PRD §3.C), apart from the one when the reader is left. */
export const SEND_INTERVAL = 5000
/** After a failure without a sign that the connection is back. */
export const RETRY_DELAY = 30_000

/**
 * How long an answer counts as what the server has. Long enough to send without asking while pages
 * are turned one after the other, and to hand over the last one while the page is being closed.
 */
export const SURE_FOR = 2 * SEND_INTERVAL

const SECOND = 1000

interface ProgressSyncOptions {
  bookId: number
  /** What the server had when the book was opened. */
  initial: Progress
  /** When the server was asked for `initial`. */
  askedAt?: number
  /** `initial` is only what this device knew: the answer of the server is still to come. */
  late?: Promise<Progress>
  queue: ProgressQueue
  save: (position: Position) => Promise<Progress>
  load: () => Promise<Progress>
  /** Sends without an answer, while the page is being closed. */
  beacon: (position: Position) => void
  /** Whether the browser is still signed in as the user whose position this is. */
  isSameUser: () => Promise<boolean>
  /** Another device was found to have read on while a position was being sent. */
  onElsewhere?: (page: number) => void
  /** The time of the server: the clock of a device can be hours off. */
  now?: () => number
}

/**
 * Saves the reading position of one open book. The newest `client_updated_at` wins on the server,
 * which keeps whole seconds and ignores a write that is not newer than the stored one. What may be
 * sent, and when the reader has to move, is decided in `deliver.ts`.
 */
export class ProgressSync {
  readonly #options: ProgressSyncOptions
  /** Newest position without confirmation; the queue holds the same one. */
  #unsaved: QueuedPosition | null = null
  /** Where the reader is. Null as long as the book was never opened anywhere. */
  #page: number | null
  /** The newest of the server that this reader took into account. */
  #seen: Stored
  /** When the last question was asked that the server answered. */
  #heardAt: number
  #sentAt = -Infinity
  #failed = false
  #sending: Promise<void> | null = null
  #handedOver: Position | null = null
  #timer: ReturnType<typeof setTimeout> | undefined
  #stopped = false

  constructor(options: ProgressSyncOptions) {
    this.#options = options
    const { initial, late, queue, bookId } = options
    // Read without a connection, and opened there again.
    const queued = queue.get(bookId)
    this.#unsaved = queued ?? null
    this.#page = initial.client_updated_at ? initial.page : null
    const isQueued = late && queued && timeOf(queued) === timeOf(initial)
    this.#seen = isQueued ? seenBy(queued) : asStored(initial)
    this.#heardAt = late ? -Infinity : (options.askedAt ?? Date.now())
  }

  /**
   * The answer that came after the book had opened. Gives the page of another device that read on,
   * also when pages were turned here meanwhile: that was done without knowing.
   */
  async opened(): Promise<number | null> {
    const { late, isSameUser } = this.#options
    const state = await late?.catch(() => null)
    if (!state || !(await isSameUser().catch(() => false)) || this.#stopped) return null
    await this.#noted(state)
    return this.#stopped ? null : this.#hear(state)
  }

  /** The document is open. Only the first time a book is opened counts as reading on. */
  open(page: number, pageCount: number): void {
    if (this.#page === null) this.record(page, pageCount)
  }

  /** The user moved to this page. */
  record(page: number, pageCount: number): void {
    if (this.#stopped || page === this.#page) return
    this.#page = page
    const { now = Date.now, queue, bookId } = this.#options
    const { newest, sent, ...known } = queue.known(bookId)
    const turn = known.turn + 1
    // Later than anything this device has written or seen, in any tab.
    const last = Math.max(
      this.#seen.time,
      newest.time,
      timeOf(this.#unsaved),
      timeOf(queue.get(bookId)),
      ...sent.map(({ time }) => time),
    )
    const time = Math.max(Math.floor(now() / SECOND) * SECOND, last + SECOND)
    this.#unsaved = {
      page,
      percentage: Math.round((page / pageCount) * 10_000) / 100,
      client_updated_at: new Date(time).toISOString(),
      seen: this.#seen,
      turn,
    }
    queue.put(bookId, this.#unsaved)
    queue.setKnown(bookId, { turn, left: undefined })
    this.retry()
  }

  /** The page is being hidden or closed: no time to wait for an answer. */
  handOver(): void {
    const position = this.#unsaved
    if (!position || position === this.#handedOver) return
    // Often the page lives on. If not, the position is sent the next time.
    const { queue, bookId, beacon } = this.#options
    if (!this.#isSure() || !isUpToDate(queue, bookId, position)) return void this.#send()
    this.#handedOver = position
    remember(queue, bookId, position)
    const { page, percentage, client_updated_at } = position
    beacon({ page, percentage, client_updated_at })
  }

  /** The connection is back. */
  retry(): void {
    const { queue, bookId } = this.#options
    // Another tab may have left it there.
    const queued = queue.get(bookId)
    if (queued && (!this.#unsaved || turnOf(queued) > turnOf(this.#unsaved))) this.#unsaved = queued
    if (this.#unsaved) this.#schedule(this.#sentAt + SEND_INTERVAL - Date.now())
  }

  /**
   * The user returns to this tab. Another device may have read on meanwhile: gives the page it is
   * at, or null when this one is still the last. Changes nothing when the account has changed: the
   * answer is then about somebody else's position.
   */
  async resume(): Promise<number | null> {
    const { load, isSameUser } = this.#options
    if (!(await isSameUser()) || this.#stopped) return null
    const askedAt = Date.now()
    const state = await load().catch(() => null)
    if (!(await isSameUser()) || this.#stopped) return null
    if (state) await this.#noted(state)
    if (this.#stopped) return null
    const page = state && this.#hear(state, askedAt)
    if (!state) this.#heardAt = -Infinity
    this.retry()
    return page
  }

  /** The reader closes, the app stays. Resolves once the last position was sent, or could not be. */
  async stop(): Promise<void> {
    this.#stopped = true
    clearTimeout(this.#timer)
    await this.#sending
    await this.#send()
  }

  /** What is being sent has its own answer, but must not go by an older one. */
  async #noted(state: Progress): Promise<void> {
    take(this.#options.queue, this.#options.bookId, state)
    await this.#sending
  }

  #isSure = () => Date.now() - this.#heardAt < SURE_FOR

  #hear(state: Progress, askedAt = -Infinity): number | null {
    const { queue, bookId } = this.#options
    const position = this.#unsaved
    const seen = position ? seenBy(position) : this.#seen
    return this.#follow(state, judge(queue, bookId, state, position, seen), position, askedAt)
  }

  /** Gives the page the reader has to go to, if any. */
  #follow(
    state: Progress,
    verdict: Verdict,
    position: QueuedPosition | null | undefined,
    askedAt: number,
  ): number | null {
    if (verdict.is === 'stale') return null
    const { queue, bookId, initial } = this.#options
    this.#seen = asStored(state)
    this.#heardAt = Math.max(this.#heardAt, askedAt)
    // Opened here for the first time, but not anywhere.
    if (state.client_updated_at) this.#page ??= initial.page
    if (verdict.is === 'settled' && position) this.#drop(position)
    if (verdict.is !== 'elsewhere') return null
    const shown = this.#page
    // What was read here meanwhile did not know about it either.
    if (this.#unsaved) this.#drop(this.#unsaved)
    if (this.#stopped) {
      if (position) leave(queue, bookId, position, state)
      return null
    }
    // The way back leads to the page of this tab, not to one that another tab had left.
    if (position && position.page !== shown) leave(queue, bookId, position, state)
    else if (queue.known(bookId).left?.page === shown) queue.setKnown(bookId, { left: undefined })
    this.#page = state.page
    return state.page === shown ? null : state.page
  }

  #drop(position: QueuedPosition): void {
    this.#options.queue.remove(this.#options.bookId, position)
    if (this.#unsaved === position) this.#unsaved = null
  }

  #schedule(delay: number): void {
    if (this.#stopped || this.#sending) return // the next one is planned once that is done
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => void this.#send(), Math.max(0, delay))
  }

  #send(): Promise<void> {
    this.#sending ??= this.#attempt().finally(() => {
      this.#sending = null
      const wait = this.#failed ? RETRY_DELAY : SEND_INTERVAL
      if (this.#unsaved) this.#schedule(this.#sentAt + wait - Date.now())
    })
    return this.#sending
  }

  async #attempt(): Promise<void> {
    const position = this.#unsaved
    if (!position) return
    clearTimeout(this.#timer)
    const askedAt = Date.now()
    this.#sentAt = askedAt
    this.#failed = false
    const { queue, bookId, save, onElsewhere } = this.#options
    try {
      const { state, verdict, ...about } = await deliver({
        queue,
        bookId,
        current: () => this.#unsaved,
        isSure: this.#isSure(),
        load: this.#ask,
        save,
      })
      const page = this.#follow(state, verdict, about.position, askedAt)
      if (page !== null) onElsewhere?.(page)
    } catch (error) {
      this.#heardAt = -Infinity
      this.#failed = !isRefused(error)
      if (isMissing(error)) {
        // It stays in the queue, for features/offline/sync.ts.
        if (this.#unsaved === position) this.#unsaved = null
      } else if (!this.#failed) this.#drop(position)
    }
  }

  #ask = async (): Promise<Progress> => {
    const { load, isSameUser } = this.#options
    const state = await load()
    // Then it is about somebody else's position.
    if (!(await isSameUser())) throw new Error('The account has changed.')
    return state
  }
}
