import { useState } from 'react'
import { onAccountLeft, setUnsavedWork } from '@/lib/unsaved-work'

export interface Draft {
  /** 0 = belum dipilih. */
  rating: number
  comment: string
}

/**
 * Bertahan bila halamannya ditinggalkan, mis. ke halaman login karena sesinya habis. Hanya di memori
 * tab ini, dan kuncinya memuat id user.
 */
const drafts = new Map<string, Draft>()
const workName = (key: string) => `review:${key}`

onAccountLeft((keep) => {
  for (const key of drafts.keys()) {
    if (keep !== null && key.startsWith(`${keep}:`)) continue
    drafts.delete(key)
    setUnsavedWork(workName(key), false)
  }
})

const NOTHING: Draft = { rating: 0, comment: '' }

/** `saved`: ulasannya di server. Formulir yang isinya sama belum berisi pekerjaan. */
export function useDraft(userId: number, bookId: number, saved: Draft | null) {
  const key = `${userId}:${bookId}`
  const [draft, setDraft] = useState(() => drafts.get(key) ?? null)
  function change(next: Draft | null) {
    if (next) drafts.set(key, next)
    else drafts.delete(key)
    const { rating, comment } = saved ?? NOTHING
    const isChanged =
      next !== null && (next.rating !== rating || next.comment.trim() !== comment.trim())
    setUnsavedWork(workName(key), isChanged)
    setDraft(next)
  }
  return [draft, change] as const
}
