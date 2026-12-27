import type { components } from '@/api/schema'
import { pendingChanged, positionsKey, progressKey, read as readObject } from '@/lib/pending'

export type Position = components['schemas']['ProgressPositionUpdate']
export type Progress = components['schemas']['ReadingProgress']

/** A position the server had. `time` 0: none. */
export interface Stored {
  page: number
  time: number
  status?: Progress['status']
}

/**
 * `seen`: what the reader knew of the server when the user moved here. `turn`: counts the moves on
 * this device, for their order also when its clock is put right in between. Both are missing in
 * positions of before AB-051, which were only written when nothing newer was known.
 */
export type QueuedPosition = Position & { seen?: Stored; turn?: number }

/** What all tabs of this device know together about the position in one book. */
interface Known {
  /** The newest the server has answered. With a `turn` when the user went there on this device. */
  newest: Stored & { turn?: number }
  /** Sent from this device since. The answer may be lost, so any of them may be on the server. */
  sent: { page: number; time: number; turn: number }[]
  /** The last on this device, in any tab. */
  turn: number
  /** Where the user was here when another device won and no reader was open to say so. */
  left?: { page: number; turn: number }
}

/**
 * The positions of one user on this device, one per book: only the newest matters. Kept per user, so
 * that they are never sent for somebody else who signs in on the same browser.
 */
export interface ProgressQueue {
  /** Not confirmed by the server yet. */
  get: (bookId: number) => QueuedPosition | undefined
  books: () => number[]
  put: (bookId: number, position: QueuedPosition) => void
  /** Only when it still is this position: a newer one may have been queued meanwhile. */
  remove: (bookId: number, position: Position) => void
  known: (bookId: number) => Known
  setKnown: (bookId: number, change: Partial<Known>) => void
}

export const timeOf = (state: { client_updated_at: string | null } | null | undefined): number =>
  Date.parse(state?.client_updated_at ?? '') || 0

export const asStored = (state: Progress): Stored => ({
  page: state.page,
  time: timeOf(state),
  status: state.status,
})

const NOTHING_KNOWN: Known = { newest: { page: 1, time: 0 }, sent: [], turn: 0 }

const isPosition = (value: unknown): value is QueuedPosition => {
  const { page, percentage, client_updated_at: time } = (value ?? {}) as Partial<Position>
  return (
    typeof page === 'number' &&
    typeof percentage === 'number' &&
    typeof time === 'string' &&
    !Number.isNaN(Date.parse(time))
  )
}

const isKnown = (value: unknown): value is Known => {
  const { newest, sent, turn } = (value ?? {}) as Partial<Known>
  return typeof newest?.time === 'number' && Array.isArray(sent) && typeof turn === 'number'
}

/** One object per book. Without storage it still works for as long as the page is open. */
function entries<T>(key: string, isValid: (value: unknown) => value is T) {
  let memory: Record<string, T> | null = null
  return {
    read(): Record<string, T> {
      if (memory) return memory
      const stored = Object.entries<unknown>(readObject(key))
      return Object.fromEntries(stored.filter((entry): entry is [string, T] => isValid(entry[1])))
    },
    write(all: Record<string, T>) {
      try {
        if (Object.keys(all).length === 0) localStorage.removeItem(key)
        else localStorage.setItem(key, JSON.stringify(all))
        memory = null
      } catch {
        // Private mode or full storage.
        memory = all
      }
    },
  }
}

export function progressQueue(userId: number): ProgressQueue {
  const queue = entries(progressKey(userId), isPosition)
  const positions = entries(positionsKey(userId), isKnown)
  const write = (all: Record<string, QueuedPosition>) => {
    queue.write(all)
    pendingChanged()
  }
  const known = (bookId: number) => positions.read()[bookId] ?? NOTHING_KNOWN
  return {
    get: (bookId) => queue.read()[bookId],
    books: () => Object.keys(queue.read()).map(Number),
    put: (bookId, position) => write({ ...queue.read(), [bookId]: position }),
    remove: (bookId, position) => {
      const { [bookId]: queued, ...rest } = queue.read()
      if (queued?.client_updated_at === position.client_updated_at && queued.page === position.page)
        write(rest)
    },
    known,
    setKnown: (bookId, change) =>
      positions.write({ ...positions.read(), [bookId]: { ...known(bookId), ...change } }),
  }
}
