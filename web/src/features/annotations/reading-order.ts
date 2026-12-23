import type { HighlightItem, PageNoteItem } from './data/types'

/** Notes about a page come before the highlights on it: the sort is stable. */
export function inReadingOrder<H extends HighlightItem, N extends PageNoteItem>(all: {
  highlights: readonly H[]
  pageNotes: readonly N[]
}) {
  const notes = all.pageNotes.map((note) => ({ note, page: note.page }))
  const highlights = all.highlights.map((highlight) => ({ highlight, page: highlight.page }))
  return [...notes, ...highlights].sort((a, b) => a.page - b.page)
}
