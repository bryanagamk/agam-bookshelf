import type { components } from '@/api/schema'
import { pendingChanged, progressKey } from '@/lib/pending'

export type Position = components['schemas']['ProgressPositionUpdate']

/**
 * `after`: the newest time known of the server when this was read, while the server was still being
 * asked. If it turns out to have a newer one, another device read on and this must not replace it.
 */
export type QueuedPosition = Position & { after?: number }

/**
 * Positions the server has not confirmed yet, one per book: only the newest matters. Kept per user,
 * so that they are never sent for somebody else who signs in on the same browser.
 */
export interface ProgressQueue {
  get: (bookId: number) => QueuedPosition | undefined
  books: () => number[]
  put: (bookId: number, position: QueuedPosition) => void
  /** Only when it still is this position: a newer one may have been queued meanwhile. */
  remove: (bookId: number, position: Position) => void
}

type Entries = Record<string, QueuedPosition>

const isPosition = (value: unknown): value is QueuedPosition => {
  const { page, percentage, client_updated_at: time } = (value ?? {}) as Partial<Position>
  return (
    typeof page === 'number' &&
    typeof percentage === 'number' &&
    typeof time === 'string' &&
    !Number.isNaN(Date.parse(time))
  )
}

export function progressQueue(userId: number): ProgressQueue {
  const key = progressKey(userId)
  // Without storage it still works for as long as the page is open.
  let memory: Entries = {}
  const read = (): Entries => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(key) ?? '{}')
      if (typeof stored !== 'object' || stored === null) return {}
      return Object.fromEntries(Object.entries(stored).filter(([, value]) => isPosition(value)))
    } catch {
      return memory
    }
  }
  const write = (entries: Entries) => {
    memory = entries
    try {
      if (Object.keys(entries).length === 0) localStorage.removeItem(key)
      else localStorage.setItem(key, JSON.stringify(entries))
    } catch {
      // Private mode or full storage.
    }
    pendingChanged()
  }
  return {
    get: (bookId) => read()[bookId],
    books: () => Object.keys(read()).map(Number),
    put: (bookId, position) => write({ ...read(), [bookId]: position }),
    remove: (bookId, position) => {
      const { [bookId]: queued, ...rest } = read()
      if (queued?.client_updated_at === position.client_updated_at && queued.page === position.page)
        write(rest)
    },
  }
}
