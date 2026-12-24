import type { AnnotationSearchItem, AnnotationSearchPage, BookRef, Highlight, Note } from './queries'

export interface BookGroup {
  /** Buku yang sama bisa muncul lagi di halaman hasil berikutnya. */
  key: string
  book: BookRef
  items: AnnotationSearchItem[]
}

/** Satu baris anotasi, dari pencarian atau dari satu buku. */
export type RowItem = { type: 'highlight'; highlight: Highlight } | { type: 'page_note'; note: Note }

export const itemKey = (item: RowItem) =>
  item.type === 'highlight' ? `h${item.highlight.id}` : `n${item.note.id}`

/**
 * Mengelompokkan per buku, dalam urutan buku yang pertama ditemukan. Hanya di dalam satu halaman
 * hasil: halaman berikutnya tidak boleh menyisipkan apa pun di atas yang sedang dibaca.
 */
export function groupByBook(pages: readonly AnnotationSearchPage[]): BookGroup[] {
  const groups: BookGroup[] = []
  const seen = new Set<string>()
  pages.forEach((page, index) => {
    const here = new Map<number, BookGroup>()
    const last = groups.at(-1)
    if (last) here.set(last.book.id, last)
    for (const item of page.items) {
      // Anotasi baru menggeser isi halaman di antara dua request.
      const key = itemKey(item)
      if (seen.has(key)) continue
      seen.add(key)
      let group = here.get(item.book.id)
      if (!group) {
        group = { key: `${index}-${item.book.id}`, book: item.book, items: [] }
        here.set(item.book.id, group)
        groups.push(group)
      }
      group.items.push(item)
    }
  })
  return groups
}
