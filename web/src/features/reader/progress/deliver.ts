import { ApiError } from '@/api/errors'
import {
  asStored,
  timeOf,
  type Position,
  type Progress,
  type ProgressQueue,
  type QueuedPosition,
  type Stored,
} from './queue'

/*
 * Whose position the server keeps, when several devices read the same book.
 *
 * What a device knows, for each book:
 * - `seen`, with every position: what the reader showed of the server when the user moved there.
 * - `newest`: the last the server has answered to any tab, and whether this device wrote it.
 * - `sent`: what this device has sent since. A lost answer says nothing about whether it arrived.
 * All of it is on the disk before anything is sent, so a request that is slow, fails or dies with
 * the page changes nothing about what may be sent the next time.
 *
 * What the server has is one of these:
 * - written here (`newest.turn`, or in `sent`): never a reason to move the reader, or to drop a
 *   position that is newer.
 * - known to the reader (not newer than `seen`): may be replaced.
 * - of another device, and not seen here: is never replaced. The reader goes there and offers the
 *   way back; without a reader, `left` keeps where the user was until the next one opens.
 *
 * So the server is asked before each position that is sent, unless it has answered just now. What
 * another device writes between that answer and our write can still be replaced when it was read
 * earlier than ours: only the server could prevent that, and it has no conditional write.
 */
export type Verdict =
  /** The answer is older than what is known. */
  | { is: 'stale' }
  | { is: 'elsewhere' }
  | { is: 'settled' }
  /** May be sent, perhaps with a later time than it was queued with. */
  | { is: 'free'; position: QueuedPosition }

/** `maxClockAhead` of the server. */
const CLOCK_AHEAD = 60_000

/** From before `seen` was kept: written when nothing newer was known. */
export const seenBy = (position: QueuedPosition): Stored =>
  position.seen ?? { page: 0, time: timeOf(position) }

export const turnOf = (position: QueuedPosition | null | undefined): number => position?.turn ?? 0

/**
 * Remembers the answer, unless it is older than what is known. Gives which turn of this
 * device it is; undefined when it is of another one.
 */
export function take(
  queue: ProgressQueue,
  bookId: number,
  state: Progress,
  /** Asked again: the server really has gone back, as after restoring a backup. */
  isBack = false,
): { isStale: boolean; turn?: number } {
  const { newest, sent } = queue.known(bookId)
  const at = asStored(state)
  if (!isBack && at.time < newest.time) return { isStale: true }
  const isNewest = at.time === newest.time && at.page === newest.page
  const own = sent.findLast(
    // The server gives a time that is more than a minute ahead of its clock an earlier one.
    ({ page, time }) => page === at.page && (time === at.time || time > at.time + CLOCK_AHEAD),
  )
  const turn = isNewest ? newest.turn : own?.turn
  queue.setKnown(bookId, {
    newest: { ...at, turn },
    sent: sent.filter(({ time }) => time > at.time),
  })
  return { isStale: false, turn }
}

/** What the answer of the server means for `position`. */
export function judge(
  queue: ProgressQueue,
  bookId: number,
  state: Progress,
  position: QueuedPosition | null | undefined,
  seen: Stored,
  isBack = false,
): Verdict {
  const { isStale, turn } = take(queue, bookId, state, isBack)
  if (isStale) return { is: 'stale' }
  const at = asStored(state)
  // Marking a book as finished has a time too, but moves nobody.
  const isStatus = at.page === seen.page && at.status !== seen.status
  const isForeign = turn === undefined && !isStatus && at.time > seen.time
  const isLater = timeOf(position) > at.time
  if (isForeign && (at.page !== position?.page || !isLater)) return { is: 'elsewhere' }
  if (!position || (turn !== undefined && turnOf(position) <= turn)) return { is: 'settled' }
  if (isLater) return { is: 'free', position }
  const time = new Date(at.time + 1000).toISOString()
  return { is: 'free', position: { ...position, client_updated_at: time } }
}

/** Nothing was heard of another device since the user went there, not in another tab either. */
export function isUpToDate(queue: ProgressQueue, bookId: number, position: QueuedPosition): boolean {
  const { newest } = queue.known(bookId)
  if (timeOf(position) <= newest.time) return false
  if (newest.turn !== undefined) return newest.turn < turnOf(position)
  return newest.time <= seenBy(position).time
}

/** From now on the server may have it. */
export function remember(queue: ProgressQueue, bookId: number, position: QueuedPosition): void {
  const { sent } = queue.known(bookId)
  const time = timeOf(position)
  if (sent.some((old) => old.time === time && old.page === position.page)) return
  queue.setKnown(bookId, { sent: [...sent, { page: position.page, time, turn: turnOf(position) }] })
}

/** Another device won, with `state`, and the user has not been told here. Only the last place counts. */
export function leave(
  queue: ProgressQueue,
  bookId: number,
  position: QueuedPosition,
  state: Progress,
): void {
  const turn = turnOf(position)
  if (position.page !== state.page && turn >= (queue.known(bookId).left?.turn ?? 0))
    queue.setKnown(bookId, { left: { page: position.page, turn } })
}

interface Delivery {
  queue: ProgressQueue
  bookId: number
  /** The newest position to send: it may have changed while the server was asked. */
  current: () => QueuedPosition | null | undefined
  /** The server has answered just now. */
  isSure: boolean
  load: () => Promise<Progress>
  save: (position: Position) => Promise<Progress>
}

/** Sends the position if it may be sent. The verdict is about the `position` that comes with it. */
export async function deliver({ queue, bookId, current, isSure, load, save }: Delivery): Promise<{
  state: Progress
  verdict: Verdict
  position: QueuedPosition | null | undefined
}> {
  let position = current()
  let sending: QueuedPosition | null | undefined = position
  if (!isSure || !position || !isUpToDate(queue, bookId, position)) {
    let state: Progress
    let verdict: Verdict
    let isAgain = false
    do {
      const before = queue.known(bookId).newest.time
      state = await load()
      position = current()
      const seen = position ? seenBy(position) : asStored(state)
      const isBack = isAgain && timeOf(state) < before
      verdict = judge(queue, bookId, state, position, seen, isBack)
      isAgain = true
    } while (verdict.is === 'stale')
    if (verdict.is !== 'free') return { state, verdict, position }
    sending = verdict.position
  }
  const { page, percentage, client_updated_at } = sending!
  remember(queue, bookId, sending!)
  const state = await save({ page, percentage, client_updated_at })
  const time = timeOf(sending)
  if (state.page !== page || timeOf(state) > time) {
    // Not applied: the server has a newer one. The user may have gone on meanwhile.
    position = current() ?? position!
    return { state, verdict: judge(queue, bookId, state, position, seenBy(position)), position }
  }
  take(queue, bookId, state)
  return { state, verdict: { is: 'settled' }, position }
}

/** The server will answer the same next time. */
export function isRefused(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false
  return error.status >= 400 && error.status < 500 && ![401, 403, 408, 429].includes(error.status)
}

/** Deleted, or private for now: then the position is of use again later. */
export const isMissing = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 404

/**
 * Sends what is in the queue, without a reader. Gives what the server has, or null when there was
 * nothing or the server refuses it. When there is no such book, it throws, and the position stays.
 */
export async function deliverQueued(
  options: Pick<Delivery, 'queue' | 'bookId' | 'load' | 'save'>,
): Promise<Progress | null> {
  const { queue, bookId } = options
  const queued = queue.get(bookId)
  if (!queued) return null
  try {
    const current = () => queue.get(bookId)
    const { state, verdict, position } = await deliver({ ...options, current, isSure: false })
    if (position && verdict.is === 'elsewhere') leave(queue, bookId, position, state)
    if (position && (verdict.is === 'elsewhere' || verdict.is === 'settled'))
      queue.remove(bookId, position)
    return state
  } catch (error) {
    if (!isRefused(error) || isMissing(error)) throw error
    queue.remove(bookId, queued)
    return null
  }
}
