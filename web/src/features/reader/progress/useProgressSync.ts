import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useEffectEvent, useRef } from 'react'
import { ApiError, networkError } from '@/api/errors'
import { confirmSession } from '@/features/auth/current-user'
import { findBook, isComplete, latestProgress, openFile } from '@/features/offline/library'
import { savedIds } from '@/features/offline/saved'
import { goneBooks } from '@/lib/pending'
import type { LocalFile } from '../pdf/source'
import { ProgressSync } from './progressSync'
import { progressQueue, type Progress } from './queue'
import {
  isContinueReading,
  isSignedIn,
  load,
  refreshContinueReading,
  save,
  sendQueued,
  startReading,
} from './send'
import { serverNow } from './serverClock'

/** A tab that is shown again asks at most this often whether another device read on. */
export const CHECK_INTERVAL = 5000

/** A server that has not answered by now does not hold up a book that is on this device. */
const SERVER_TIMEOUT_MS = 4000

export interface Opening {
  progress: Progress
  /** When the server was asked. */
  askedAt: number
  /** What the server answers after all, when `progress` is only what this device knew. */
  late?: Promise<Progress>
  /** Where the user was on this device when another one had read on, and nobody was told. */
  left?: number
  /** The book is on this device. */
  local: LocalFile | null
  /** Known without the server. */
  title?: string
}

const NEVER_OPENED = {
  page: 1,
  percentage: 0,
  status: 'unread',
  client_updated_at: null,
  updated_at: null,
} as const

/** Where to open a book. Always asks the server: another device may have read on. */
export function useOpening(userId: number, bookId: number) {
  return useQuery({
    queryKey: ['reader-progress', userId, bookId],
    queryFn: async ({ client, signal }): Promise<Opening> => {
      const askedAt = Date.now()
      const opened = (progress: Progress, more?: Partial<Opening>): Opening => {
        const left = progressQueue(userId).known(bookId).left?.page
        return { progress, askedAt, left, local: null, ...more }
      }
      const ask = async () =>
        (await sendQueued(client, userId, bookId)) ?? (await load(userId, bookId, signal))
      if (!savedIds(userId).has(bookId)) return opened(await ask())
      const local = await openFile(userId, bookId).catch(() => null)
      const stored = local && (await findBook(userId, bookId).catch(() => undefined))
      if (!stored || !isComplete(stored)) return opened(await ask())
      const { title } = stored.detail
      const answer = ask()
      try {
        return opened(await inTime(answer), { local, title })
      } catch (error) {
        if (error instanceof ApiError && error.status > 0 && error.status < 500) throw error
        const progress = latestProgress(stored) ?? { book_id: bookId, ...NEVER_OPENED }
        return opened(progress, { late: answer, local, title })
      }
    },
    // Offline this must end in a message, not in waiting without one.
    networkMode: 'always',
    gcTime: 0,
    staleTime: Infinity,
  })
}

async function inTime<T>(answer: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(networkError()), SERVER_TIMEOUT_MS)
  })
  try {
    return await Promise.race([answer, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/** The catalog and the detail page show the progress as well, and the badges count finished books. */
function showProgress(client: QueryClient) {
  void client.invalidateQueries({
    queryKey: ['books'],
    predicate: ({ queryKey }) => !isContinueReading(queryKey),
  })
  refreshContinueReading(client)
  void client.invalidateQueries({ queryKey: ['achievements'] })
}

interface Options {
  userId: number
  bookId: number
  initial: Progress
  askedAt: number
  late?: Promise<Progress>
  /** Another device read on while this tab was in the background. */
  onMovedElsewhere: (page: number) => void
}

/** Saves the position of the open book; pass the results to `PdfReader`. */
export function useProgressSync({
  userId,
  bookId,
  initial,
  askedAt,
  late,
  onMovedElsewhere,
}: Options) {
  const queryClient = useQueryClient()
  const sync = useRef<ProgressSync | null>(null)
  const movedElsewhere = useEffectEvent(onMovedElsewhere)
  const initialState = useEffectEvent(() => ({ initial, askedAt, late }))

  useEffect(() => {
    const queue = progressQueue(userId)
    const isSameUser = async () =>
      (await confirmSession(queryClient)) && isSignedIn(queryClient, userId)
    let isListed = false
    const current = new ProgressSync({
      bookId,
      ...initialState(),
      queue,
      save: async (position) => {
        const state = await save(queryClient, userId, bookId, position)
        // From the first saved position on the book belongs in "Lanjutkan membaca". Asking for that
        // only when the reader closes is too late for "Beranda" behind it.
        if (!isListed && sync.current === current) refreshContinueReading(queryClient)
        isListed = true
        return state
      },
      load: () => load(userId, bookId),
      isSameUser,
      now: serverNow,
      onElsewhere: (page) => movedElsewhere(page),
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
    current.retry()
    void current.opened().then((page) => {
      if (page !== null) movedElsewhere(page)
    })

    let checkedAt = -Infinity
    let nextCheck: ReturnType<typeof setTimeout> | undefined
    const check = () => {
      checkedAt = Date.now()
      current.resume().then(
        (page) => {
          if (page !== null) movedElsewhere(page)
        },
        // Who is signed in could not be asked. The position stays in the queue.
        () => current.retry(),
      )
    }
    const onVisibilityChange = () => {
      clearTimeout(nextCheck)
      if (document.visibilityState === 'hidden') return current.handOver()
      const wait = checkedAt + CHECK_INTERVAL - Date.now()
      if (wait <= 0) check()
      else nextCheck = setTimeout(check, wait)
    }
    const onPageHide = () => current.handOver()
    // Read offline, perhaps on two devices: the last one wins, also when that was not this one.
    const onOnline = check
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('online', onOnline)

    const stopReading = startReading(bookId)
    // Books that were read offline and not opened since. Of those that are gone, offline/sync.ts asks
    // whether they are back.
    void (async () => {
      const gone = goneBooks(userId)
      for (const other of queue.books()) {
        if (other !== bookId && !gone.has(other)) await sendQueued(queryClient, userId, other).catch(() => {})
      }
    })()
    return () => {
      clearTimeout(nextCheck)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('online', onOnline)
      sync.current = null
      void current.stop().then(() => {
        stopReading()
        showProgress(queryClient)
      })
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
