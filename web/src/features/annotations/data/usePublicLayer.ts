import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { api, unwrap } from '@/api/client'
import { ApiError } from '@/api/errors'
import { currentUserQuery } from '@/features/auth/current-user'
import type { Rect } from '../engine'
import type { PublicAnnotations, PublicHighlightItem, PublicNoteItem } from './types'

const storageKey = (userId: number) => `agam.reader.public-annotations.${userId}`

/** Off until the user turns it on (D32). */
function loadShown(userId: number): boolean {
  try {
    return localStorage.getItem(storageKey(userId)) === 'on'
  } catch {
    return false
  }
}

function saveShown(userId: number, shown: boolean): void {
  try {
    if (shown) localStorage.setItem(storageKey(userId), 'on')
    else localStorage.removeItem(storageKey(userId))
  } catch {
    // Private mode or full storage: the choice still applies to this visit.
  }
}

export interface PublicItems {
  highlights: PublicHighlightItem[]
  pageNotes: PublicNoteItem[]
}

/** What other users made public in a book. The keys differ from those of the user's own. */
function toItems(data: PublicAnnotations): PublicItems {
  return {
    highlights: data.highlights.map(({ id, page, color, quote, rects, note, owner }) => ({
      ...{ key: `public-h${id}`, id, page, color, quote, note, owner },
      rects: rects as unknown as Rect[],
      is_public: true,
      unsure: false,
      unsaved: false,
      restoring: false,
    })),
    pageNotes: data.page_notes.map(({ id, page, body, owner }) => ({
      ...{ key: `public-n${id}`, id, page, body, owner },
      is_public: true,
      unsure: false,
    })),
  }
}

/** The annotations other users made public, once the user wants to see them. */
export function usePublicLayer(userId: number, bookId: number) {
  const client = useQueryClient()
  const [shown, setShown] = useState(() => loadShown(userId))
  const queryKey = ['public-annotations', userId, bookId]
  const { data, error, isFetching, refetch } = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      unwrap(
        api.GET('/api/books/{bookId}/annotations/public', { params: { path: { bookId } }, signal }),
      ),
    enabled: shown,
    // What was withdrawn must not come back from a cache.
    gcTime: 0,
    // Offline this must end in a message, not in waiting without one.
    networkMode: 'always',
  })
  const items = useMemo(() => (shown && data ? toItems(data) : null), [shown, data])

  return {
    shown,
    items,
    error: data ? null : error,
    isFetching,
    refresh: () => void refetch(),
    setShown(next: boolean) {
      saveShown(userId, next)
      setShown(next)
      if (!next) client.removeQueries({ queryKey })
    },
    /**
     * For admins. Rejects when it is still there. False: its owner has deleted it or made it
     * private meanwhile, so nobody else sees it any more either way.
     */
    async remove(item: PublicHighlightItem | PublicNoteItem): Promise<boolean> {
      const isHighlight = 'quote' in item
      let removed = true
      try {
        await unwrap(
          isHighlight
            ? api.DELETE('/api/highlights/{highlightId}', {
                params: { path: { highlightId: item.id } },
              })
            : api.DELETE('/api/notes/{noteId}', { params: { path: { noteId: item.id } } }),
        )
      } catch (cause) {
        const status = cause instanceof ApiError ? cause.status : 0
        // No admin any more: what only admins can do must go away.
        if (status === 403)
          void client.invalidateQueries({ queryKey: currentUserQuery.queryKey })
        if (status !== 404) throw cause
        removed = false
      }
      await client.cancelQueries({ queryKey })
      client.setQueryData<PublicAnnotations>(
        queryKey,
        (old) =>
          old && {
            ...old,
            highlights: old.highlights.filter(({ id }) => !isHighlight || id !== item.id),
            page_notes: old.page_notes.filter(({ id }) => isHighlight || id !== item.id),
          },
      )
      return removed
    },
  }
}
export type PublicLayer = ReturnType<typeof usePublicLayer>
