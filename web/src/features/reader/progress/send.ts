import type { QueryClient } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import { ApiError } from '@/api/errors'
import { currentUserQuery } from '@/features/auth/current-user'
import { keepProgress } from '@/features/offline/library'
import { savedIds } from '@/features/offline/saved'
import { deliverQueued } from './deliver'
import { progressQueue, type Position, type Progress } from './queue'
import { readServerClock } from './serverClock'

/**
 * A request without an answer holds up every later position, and browsers wait for minutes or without
 * end: when the phone changed networks, or when the server hangs. After this long it is sent anew.
 *
 * All of it is less than 1 KB, so a connection that works at all is done far sooner: at 2 seconds for
 * each way there and back, a new connection with TLS takes about 8, and 10 more are for `confirmSession`.
 * A write that arrives after all does no harm: its time tells the server that it is old, or that it
 * has it already.
 */
export const ANSWER_TIMEOUT = 30_000

/** Ends with `outer`, or after that time. `AbortSignal.any` is only there since Safari 17.4. */
function limited(outer?: AbortSignal): AbortSignal {
  const limit = AbortSignal.timeout(ANSWER_TIMEOUT)
  if (!outer) return limit
  const either = new AbortController()
  for (const signal of [outer, limit]) {
    const abort = () => either.abort(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  }
  return either.signal
}

const open: number[] = []

/** The reader of this book sends its position itself. */
export const isReading = (bookId: number) => open.includes(bookId)

export function startReading(bookId: number): () => void {
  open.push(bookId)
  return () => void open.splice(open.indexOf(bookId), 1)
}

const path = (bookId: number) => ({ params: { path: { bookId } } })
/** Every answer tells the time, also when a book opens by sending what was queued. */
export async function timed<T extends { response: Response }>(call: Promise<T>): Promise<T> {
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

export async function load(userId: number, bookId: number, outer?: AbortSignal) {
  const signal = limited(outer)
  const call = api.GET('/api/books/{bookId}/progress', { ...path(bookId), signal })
  return keep(userId, bookId, await unwrap(timed(call), signal))
}

/** The client checks the session, but not whose position this is: the account may have changed. */
export const isSignedIn = (client: QueryClient, userId: number) =>
  client.getQueryData(currentUserQuery.queryKey)?.id === userId

function checkAccount(client: QueryClient, userId: number): void {
  if (isSignedIn(client, userId)) return
  throw new ApiError({ status: 401, code: 'session_changed', message: 'Akun sudah berganti.' })
}

export async function save(client: QueryClient, userId: number, bookId: number, body: Position) {
  checkAccount(client, userId)
  const signal = limited()
  const call = api.PUT('/api/books/{bookId}/progress', { ...path(bookId), body, signal })
  const state = await unwrap(timed(call), signal)
  // Before it leaves the queue, so that there is always one of the two.
  return keep(userId, bookId, state)
}

/** Sends a position left over from last time; see `deliverQueued`. */
export async function sendQueued(client: QueryClient, userId: number, bookId: number) {
  const state = await deliverQueued({
    queue: progressQueue(userId),
    bookId,
    load: async () => {
      const state = await load(userId, bookId)
      checkAccount(client, userId)
      return state
    },
    save: (body) => save(client, userId, bookId, body),
  })
  if (state) {
    refreshContinueReading(client)
    // The book may be finished now, which the numbers of its series and the badges tell.
    void client.invalidateQueries({
      queryKey: ['books'],
      predicate: ({ queryKey }) => isSeries(queryKey),
    })
    void client.invalidateQueries({ queryKey: ['achievements'] })
  }
  return state
}

export const isContinueReading = (key: readonly unknown[]) => key[1] === 'continue'

/** See `filterValuesQuery` and `seriesBooksQuery` in features/catalog/queries.ts. */
const isSeries = (key: readonly unknown[]) =>
  key[1] === 'series' || (key[1] === 'filter-values' && key[2] === 'series')

/** Now, although nobody may be looking at it: "Beranda" then shows the right book at once. */
export function refreshContinueReading(client: QueryClient) {
  void client.invalidateQueries({
    queryKey: ['books'],
    predicate: ({ queryKey }) => isContinueReading(queryKey),
    refetchType: 'all',
  })
}
