import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { AnnotationStore } from './store'

/** The user's annotations of a book, and the store that changes them. */
export function useAnnotations(userId: number, bookId: number) {
  const client = useQueryClient()
  const [store] = useState(() => new AnnotationStore(client, userId, bookId))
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
  const annotations = useMemo(() => (data ? store.view(data, outbox) : null), [store, data, outbox])

  const loaded = data !== undefined
  useEffect(() => {
    if (!loaded) return
    const retry = () => void store.retryUnsaved(true)
    retry()
    window.addEventListener('online', retry)
    return () => window.removeEventListener('online', retry)
  }, [store, loaded])
  return { store, annotations, drafts, error: data ? null : error, isFetching }
}
