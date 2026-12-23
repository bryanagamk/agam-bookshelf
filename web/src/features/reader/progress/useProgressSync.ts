import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useEffectEvent, useRef } from 'react'
import { api, unwrap } from '@/api/client'
import { ApiError } from '@/api/errors'
import { confirmSession, currentUserQuery } from '@/features/auth/current-user'
import { isRefused, ProgressSync, type Progress } from './progressSync'
import { progressQueue, type Position } from './queue'
import { readServerClock, serverNow } from './serverClock'

/** A tab that is shown again asks at most this often whether another device read on. */
export const CHECK_INTERVAL = 5000

const path = (bookId: number) => ({ params: { path: { bookId } } })
/** Every answer tells the time, also when a book opens by sending what was queued. */
async function timed<T extends { response: Response }>(call: Promise<T>): Promise<T> {
  const startedAt = Date.now()
  const answer = await call
  readServerClock(answer.response, startedAt)
  return answer
}
const load = (bookId: number, signal?: AbortSignal) =>
  unwrap(timed(api.GET('/api/books/{bookId}/progress', { ...path(bookId), signal })))

/** The client checks the session, but not whose position this is: the account may have changed. */
const isSignedIn = (client: QueryClient, userId: number) =>
  client.getQueryData(currentUserQuery.queryKey)?.id === userId

async function save(client: QueryClient, userId: number, bookId: number, body: Position) {
  if (!isSignedIn(client, userId)) {
    throw new ApiError({ status: 401, code: 'session_changed', message: 'Akun sudah berganti.' })
  }
  return unwrap(timed(api.PUT('/api/books/{bookId}/progress', { ...path(bookId), body })))
}

/** Sends a position left over from last time. Null when there is none or the server refuses it. */
async function sendQueued(client: QueryClient, userId: number, bookId: number) {
  const queue = progressQueue(userId)
  const position = queue.get(bookId)
  if (!position) return null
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

/** Where to open a book. Always asks the server: another device may have read on. */
export function useStoredProgress(userId: number, bookId: number) {
  return useQuery({
    queryKey: ['reader-progress', userId, bookId],
    queryFn: async ({ client, signal }): Promise<Progress> =>
      (await sendQueued(client, userId, bookId)) ?? (await load(bookId, signal)),
    // Offline this must end in a message, not in waiting without one.
    networkMode: 'always',
    gcTime: 0,
    staleTime: Infinity,
  })
}

const isContinueReading = (key: readonly unknown[]) => key[1] === 'continue'

/**
 * Now, although nobody may be looking at it: the catalog does not insert "Lanjutkan membaca" once
 * it is shown, so it has to be there before.
 */
function refreshContinueReading(client: QueryClient) {
  void client.invalidateQueries({
    queryKey: ['books'],
    predicate: ({ queryKey }) => isContinueReading(queryKey),
    refetchType: 'all',
  })
}

/** The catalog and the detail page show the progress as well. */
function showProgress(client: QueryClient) {
  void client.invalidateQueries({
    queryKey: ['books'],
    predicate: ({ queryKey }) => !isContinueReading(queryKey),
  })
  refreshContinueReading(client)
}

interface Options {
  userId: number
  bookId: number
  initial: Progress
  /** Another device read on while this tab was in the background. */
  onMovedElsewhere: (page: number) => void
}

/** Saves the position of the open book; pass the results to `PdfReader`. */
export function useProgressSync({ userId, bookId, initial, onMovedElsewhere }: Options) {
  const queryClient = useQueryClient()
  const sync = useRef<ProgressSync | null>(null)
  const movedElsewhere = useEffectEvent(onMovedElsewhere)
  const initialState = useEffectEvent(() => initial)

  useEffect(() => {
    const queue = progressQueue(userId)
    const isSameUser = async () =>
      (await confirmSession(queryClient)) && isSignedIn(queryClient, userId)
    let isListed = false
    const current = new ProgressSync({
      bookId,
      initial: initialState(),
      queue,
      save: async (position) => {
        const state = await save(queryClient, userId, bookId, position)
        // From the first saved position on the book belongs in "Lanjutkan membaca". Asking for that
        // only when the reader closes is too late for the catalog behind it.
        if (!isListed && sync.current === current) refreshContinueReading(queryClient)
        isListed = true
        return state
      },
      load: () => load(bookId),
      isSameUser,
      now: serverNow,
      beacon: (position) => {
        // Without a server round trip this is done before the page is gone. If it is not, the
        // position is still in the queue.
        void isSameUser().then((same) => {
          if (!same) return
          navigator.sendBeacon?.(`/api/books/${bookId}/progress`, JSON.stringify(position))
        })
      },
    })
    sync.current = current

    let checkedAt = -Infinity
    let nextCheck: ReturnType<typeof setTimeout> | undefined
    const check = () => {
      checkedAt = Date.now()
      void current.resume().then((page) => {
        if (page !== null) movedElsewhere(page)
      })
    }
    const onVisibilityChange = () => {
      clearTimeout(nextCheck)
      if (document.visibilityState === 'hidden') return current.handOver()
      const wait = checkedAt + CHECK_INTERVAL - Date.now()
      if (wait <= 0) check()
      else nextCheck = setTimeout(check, wait)
    }
    const onPageHide = () => current.handOver()
    const onOnline = () => current.retry()
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('online', onOnline)

    // Books that were read offline and not opened since.
    void (async () => {
      for (const other of queue.books()) {
        if (other !== bookId) await sendQueued(queryClient, userId, other).catch(() => {})
      }
    })()
    return () => {
      clearTimeout(nextCheck)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('online', onOnline)
      sync.current = null
      void current.stop().then(() => showProgress(queryClient))
    }
  }, [queryClient, userId, bookId])

  const onPageChange = useCallback((page: number, pageCount: number) => {
    sync.current?.record(page, pageCount)
  }, [])
  const onLoad = useCallback(({ page, pageCount }: { page: number; pageCount: number }) => {
    sync.current?.open(page, pageCount)
  }, [])
  return { onLoad, onPageChange }
}
