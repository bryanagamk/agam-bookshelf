import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { annotationStore } from './store'

/** The user's annotations of a book, and the store that changes them. */
export function useAnnotations(userId: number, bookId: number) {
  const client = useQueryClient()
  const store = annotationStore(client, userId, bookId)
  const { data, error, isFetching } = useQuery({
    queryKey: store.queryKey,
    queryFn: ({ signal }) => store.load(signal),
    // Another device may have added something since the book was open here.
    refetchOnMount: 'always',
    // Offline this must end in a message, not in waiting without one.
    networkMode: 'always',
  })
  const outbox = useSyncExternalStore(store.outbox.subscribe, store.outbox.snapshot)
  const drafts = useSyncExternalStore(store.drafts.subscribe, store.drafts.snapshot)
  const doubts = useSyncExternalStore(store.doubts.subscribe, store.doubts.snapshot)
  const annotations = useMemo(
    () => (data ? store.view(data, outbox, doubts) : null),
    [store, data, outbox, doubts],
  )

  const loaded = data !== undefined
  useEffect(() => {
    if (!loaded) return
    const retry = () => void store.retryUnsaved(true)
    const reconnect = () => {
      retry()
      store.recheck()
    }
    retry()
    window.addEventListener('online', reconnect)
    return () => window.removeEventListener('online', reconnect)
  }, [store, loaded])
  return { store, annotations, drafts, error: data ? null : error, isFetching }
}
