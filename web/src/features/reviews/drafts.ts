import { useState } from 'react'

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

export function useDraft(userId: number, bookId: number) {
  const key = `${userId}:${bookId}`
  const [draft, setDraft] = useState(() => drafts.get(key) ?? null)
  function change(next: Draft | null) {
    if (next) drafts.set(key, next)
    else drafts.delete(key)
    setDraft(next)
  }
  return [draft, change] as const
}
