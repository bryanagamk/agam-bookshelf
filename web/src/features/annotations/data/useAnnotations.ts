import { onlineManager, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { typedText } from './changes'
import { annotationStore } from './store'

/** The user's annotations of a book, and the store that changes them. */
export function useAnnotations(userId: number, bookId: number) {
  const client = useQueryClient()
  const store = annotationStore(client, userId, bookId)
  const { data, error, isFetching } = useQuery({
    queryKey: store.queryKey,
    queryFn: ({ signal }) => store.open(signal),
    // Another device may have added something since the book was open here.
    refetchOnMount: 'always',
    // Offline this must end in a message, not in waiting without one.
    networkMode: 'always',
    // The server does not answer although the browser is online, so no event will tell.
    refetchInterval: () => (store.isDetached ? 30_000 : false),
  })
  const outbox = useSyncExternalStore(store.outbox.subscribe, store.outbox.snapshot)
  const drafts = useSyncExternalStore(store.drafts.subscribe, store.drafts.snapshot)
  const changes = useSyncExternalStore(store.changes.subscribe, store.changes.snapshot)
  const doubts = useSyncExternalStore(store.doubts.subscribe, store.doubts.snapshot)
  const annotations = useMemo(
    () => (data ? store.view(data, outbox, doubts, changes, drafts) : null),
    [store, data, outbox, doubts, changes, drafts],
  )

  const loaded = data !== undefined
  useEffect(() => {
    if (!loaded) return
    const retry = () => {
      if (onlineManager.isOnline() && !store.isDetached) void store.retryUnsaved(true)
    }
    const reconnect = () => {
      retry()
      store.recheck()
    }
    retry()
    window.addEventListener('online', reconnect)
    return () => window.removeEventListener('online', reconnect)
  }, [store, loaded])
  /** Written, but only the user can decide to save it. */
  const typed = useMemo(
    () => Object.values(drafts).flatMap((draft) => typedText(draft) ?? []),
    [drafts],
  )
  return { store, annotations, drafts: typed, error: data ? null : error, isFetching }
}
