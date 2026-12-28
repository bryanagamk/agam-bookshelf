import type { BookAnnotations, Bookmark, Change, NoteDraft } from './types'

/** Where a change is kept. The last part names what it is about. */
export const slotOf = (change: Change, key = ''): string => {
  switch (change.kind) {
    case 'color':
      return `color.h${change.id}`
    case 'public':
    case 'delete':
      return `${change.kind}.${change.of}${change.id}`
    case 'bookmark':
      return `bookmark.b${change.page}`
    default:
      return `${change.kind}.${key}`
  }
}

export const isChange = (value: Partial<Change>): boolean =>
  ['color', 'public', 'delete', 'bookmark', 'discard', 'discard-note'].includes(value.kind ?? '')

/** What was deleted comes first: something new may have taken its place. */
export const inOrder = (changes: Readonly<Record<string, Change>>): string[] => {
  const isRemoval = (slot: string) => /^(delete|discard)/.test(slot)
  const slots = Object.keys(changes)
  return [...slots.filter(isRemoval), ...slots.filter((slot) => !isRemoval(slot))]
}

interface Overlaid {
  data: BookAnnotations
  /** Private here, but still public on the server. `h1` is a highlight, `n1` a note. */
  exposed: ReadonlySet<string>
}

/** What the server has, with the changes it does not know yet. */
export function overlay(
  data: BookAnnotations,
  changes: Readonly<Record<string, Change>>,
): Overlaid {
  const all = Object.values(changes)
  const exposed = new Set<string>()
  if (all.length === 0) return { data, exposed }
  const deleted = new Set(all.flatMap((c) => (c.kind === 'delete' ? [`${c.of}${c.id}`] : [])))
  const apply = <T extends { id: number; is_public: boolean }>(of: 'h' | 'n', item: T): T => {
    let next = item
    for (const change of all) {
      if (change.kind === 'color' && of === 'h' && change.id === item.id)
        next = { ...next, color: change.value }
      if (change.kind !== 'public' || change.of !== of || change.id !== item.id) continue
      if (item.is_public && !change.value) exposed.add(`${of}${item.id}`)
      next = { ...next, is_public: item.is_public || change.value }
    }
    return next
  }
  const bookmarks = new Map(data.bookmarks.map((bookmark) => [bookmark.page, bookmark]))
  for (const change of all) {
    // After a failure nobody has asked to delete what is there.
    if (change.kind !== 'bookmark' || change.failed) continue
    const { page, value } = change
    if (value.present) {
      const bookmark: Bookmark = bookmarks.get(page) ?? {
        id: -page,
        book_id: data.book_id,
        page,
        label: '',
        created_at: '',
      }
      bookmarks.set(page, { ...bookmark, label: value.label })
    } else bookmarks.delete(page)
  }
  return {
    data: {
      ...data,
      highlights: data.highlights
        .filter(({ id }) => !deleted.has(`h${id}`))
        .map((highlight) => {
          const { note } = highlight
          const isGone = note && deleted.has(`n${note.id}`)
          return { ...apply('h', highlight), note: isGone ? null : note }
        }),
      page_notes: data.page_notes
        .filter(({ id }) => !deleted.has(`n${id}`))
        .map((note) => apply('n', note)),
      bookmarks: [...bookmarks.values()],
    },
    exposed,
  }
}

/** What the user typed and has not saved. Nothing for a text that is only waiting to be sent. */
export function typedText(draft: NoteDraft | undefined): NoteDraft | undefined {
  if (!draft?.auto) return draft
  return draft.edit && { ...draft, ...draft.edit }
}
