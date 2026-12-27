import type { QueryClient } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import { ApiError } from '@/api/errors'
import { currentUserQuery } from '@/features/auth/current-user'
import { keepProgress } from '@/features/offline/library'
import { savedIds } from '@/features/offline/saved'
import { isRefused, type Progress } from './progressSync'
import { progressQueue, type Position } from './queue'
import { readServerClock } from './serverClock'

const open: number[] = []

/** The reader of this book sends its position itself. */
export const isReading = (bookId: number) => open.includes(bookId)

export function startReading(bookId: number): () => void {
  open.push(bookId)
  return () => void open.splice(open.indexOf(bookId), 1)
}

const path = (bookId: number) => ({ params: { path: { bookId } } })
/** Every answer tells the time, also when a book opens by sending what was queued. */
async function timed<T extends { response: Response }>(call: Promise<T>): Promise<T> {
  const startedAt = Date.now()
  const answer = await call
  readServerClock(answer.response, startedAt)
  return answer
}

/** With a book that is saved offline: it opens there without a connection. */
async function keep(userId: number, bookId: number, state: Progress): Promise<Progress> {
  if (state.client_updated_at && savedIds(userId).has(bookId))
    await keepProgress(userId, bookId, state).catch(() => {})
  return state
}

export const load = async (userId: number, bookId: number, signal?: AbortSignal) =>
  keep(
    userId,
    bookId,
    await unwrap(timed(api.GET('/api/books/{bookId}/progress', { ...path(bookId), signal }))),
  )

/** The client checks the session, but not whose position this is: the account may have changed. */
export const isSignedIn = (client: QueryClient, userId: number) =>
  client.getQueryData(currentUserQuery.queryKey)?.id === userId

export async function save(client: QueryClient, userId: number, bookId: number, body: Position) {
  if (!isSignedIn(client, userId)) {
    throw new ApiError({ status: 401, code: 'session_changed', message: 'Akun sudah berganti.' })
  }
  const state = await unwrap(
    timed(api.PUT('/api/books/{bookId}/progress', { ...path(bookId), body })),
  )
  // Before it leaves the queue, so that there is always one of the two.
  return keep(userId, bookId, state)
}

/** Sends a position left over from last time. Null when there is none or the server refuses it. */
export async function sendQueued(client: QueryClient, userId: number, bookId: number) {
  const queue = progressQueue(userId)
  const queued = queue.get(bookId)
  if (!queued) return null
  const { after, ...position } = queued
  if (after !== undefined) {
    const state = await load(userId, bookId)
    if ((Date.parse(state.client_updated_at ?? '') || 0) > after) {
      queue.remove(bookId, position)
      return state
    }
  }
  try {
    const state = await save(client, userId, bookId, position)
    queue.remove(bookId, position)
    refreshContinueReading(client)
    return state
  } catch (error) {
    if (!isRefused(error)) throw error
    queue.remove(bookId, position)
    return null
  }
}

export const isContinueReading = (key: readonly unknown[]) => key[1] === 'continue'

/**
 * Now, although nobody may be looking at it: the catalog does not insert "Lanjutkan membaca" once
 * it is shown, so it has to be there before.
 */
export function refreshContinueReading(client: QueryClient) {
  void client.invalidateQueries({
    queryKey: ['books'],
    predicate: ({ queryKey }) => isContinueReading(queryKey),
    refetchType: 'all',
  })
}
