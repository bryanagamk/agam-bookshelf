import type { components } from '@/api/schema'
import type { HighlightColor, Rect } from '../engine'

type Schemas = components['schemas']
export type BookAnnotations = Schemas['BookAnnotations']
export type Highlight = Schemas['Highlight']
export type Note = Schemas['Note']
export type PublicAnnotations = Schemas['PublicAnnotations']
export type Bookmark = Schemas['Bookmark']

/** A highlight as the reader shows it, also while it is not on the server yet. */
export interface HighlightItem {
  /** Stays the same when the server gives the highlight its id. */
  key: string
  page: number
  color: HighlightColor
  quote: string
  rects: Rect[]
  /** Also true while the server may still show it to others. */
  is_public: boolean
  /** It is not known yet that others cannot see it. */
  unsure: boolean
  note: Note | null
  /** Saving failed; it is only on this device. */
  unsaved: boolean
  /** Deleting it is being undone. */
  restoring: boolean
}

export interface PageNoteItem {
  key: string
  id: number
  page: number
  body: string
  is_public: boolean
  /** As in `HighlightItem`. */
  unsure: boolean
}

/** Made public by somebody else; only to be read. */
interface Shared {
  id: number
  owner: Schemas['UserRef']
}
export type PublicHighlightItem = HighlightItem & Shared
export type PublicNoteItem = PageNoteItem & Shared

export interface Annotations {
  /** In reading order. */
  highlights: HighlightItem[]
  pageNotes: PageNoteItem[]
  bookmarks: Bookmark[]
}

/** What a note belongs to. */
export type NoteTarget =
  | { kind: 'highlight'; key: string }
  /** A page note that exists. */
  | { kind: 'note'; id: number }
  /** A new note on a page. There can be several, so each has a name of its own for its draft. */
  | { kind: 'page'; page: number; draft?: string }

/** A highlight the server has not confirmed. */
export interface OutboxEntry {
  page: number
  color: HighlightColor
  quote: string
  rects: Rect[]
  is_public: boolean
  /** Sent before: the answer may have been lost, so it may exist already. */
  tried: boolean
  /** Sent as public before, so others may see it whatever `is_public` says now. */
  sent_public?: boolean
  /** The highlight whose deletion this undoes. If it is still there, nothing is created. */
  replaces?: number
  failed: boolean
}

/** Text of a note that was typed but not saved. */
export interface NoteDraft {
  target: NoteTarget
  body: string
  is_public: boolean
  page: number
  /** The highlighted text, to recognise the draft by. */
  quote?: string
  /** The highlight, once the server has given it an id. */
  highlight_id?: number
  /** The page note that an earlier version of this text already became. */
  note_id?: number
  /** Sent, but no answer came: the server may have it. `known` were there before. */
  attempt?: { body: string; known: number[] }
  /** To be saved without asking again: it was there, and deleting it is being undone. */
  auto?: boolean
}

/** One line at the bottom of the reader: what happened, and what can be done about it. */
export interface Notice {
  text: string
  tone: 'info' | 'error'
  action?: { label: string; run: () => void }
}
