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
  /** Others can see it, or that is not known: made private here, but not on the server yet. */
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
  /** The draft that is waiting to be sent for it. Then `id` is 0, or not certain. */
  target?: NoteTarget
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

/**
 * The idempotency key of an annotation that was sent, or is about to be: on the disk before that. A
 * request with it may still arrive, however late, and the server then knows it again. Never used for
 * another annotation, nor for the same one made anew.
 */
interface Sent<T> {
  idem?: string
  /** What was sent with that key. Nothing newer was made here as long as all of it is the same. */
  sent?: T[]
}

/** A highlight the server has not confirmed. */
export interface OutboxEntry extends Sent<Pick<Highlight, 'color' | 'is_public'>> {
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
  /** Made without a connection. Another device may have marked the same words meanwhile. */
  away?: boolean
}

/**
 * A change to something the server has, made without a connection. `was` is what the server had
 * then. `sent`: values that may have arrived without us knowing; if the server has yet another one,
 * it is of another device and newer.
 */
export type Change = { tried?: boolean } & (
  | { kind: 'color'; id: number; value: HighlightColor; was: HighlightColor; sent?: HighlightColor[] }
  | { kind: 'public'; of: 'h' | 'n'; id: number; value: boolean; was: boolean; sent?: boolean[] }
  | { kind: 'delete'; of: 'h' | 'n'; id: number }
  | {
      kind: 'bookmark'
      page: number
      id?: number
      value: BookmarkState
      was: BookmarkState
      sent?: string[]
      /** Its deletion was sent, so that it is gone need not be the work of another device. */
      removed?: boolean
      /**
       * The user was told that it could not be saved, and has not asked to delete anything. `value`
       * still has the label, in case it was saved after all.
       */
      failed?: boolean
      /** As in `Sent`. */
      idem?: string
    }
  /** Deleted before the server had confirmed it. */
  | { kind: 'discard'; entry: OutboxEntry }
  | {
      kind: 'discard-note'
      draft: NoteDraft
      /** This note stays, also if it is the one that was sent. */
      keep?: number
    }
)
export interface BookmarkState {
  present: boolean
  label: string
}

/** What was sent of a new note. `known` were there before. Without `idem`: by an older version. */
export interface Attempt extends Sent<NoteText> {
  /** What was sent last. */
  body: string
  known: number[]
}
export interface NoteText {
  body: string
  is_public: boolean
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
  /**
   * The page note that an earlier version of this text already became. With an `attempt` it only
   * looks like that one; the server has yet to say so.
   */
  note_id?: number
  /** Sent, but no answer came: the server may have it. */
  attempt?: Attempt
  /** Changes to an existing note that may have arrived without us knowing. With them, there is a `base`. */
  sent?: NoteText[]
  /**
   * To be saved without asking again: written without a connection, or it was there and deleting it
   * is being undone. Shown like a note.
   */
  auto?: boolean
  /** Of an `auto` text: only what was there before, instead of a change that was thrown away. */
  isRestored?: boolean
  /** What was typed on top of an `auto` text, and not saved. */
  edit?: NoteText
  /** The note as the server had it when this was written: another device may change it meanwhile. */
  base?: NoteText
}

/** One line at the bottom of the reader: what happened, and what can be done about it. */
export interface Notice {
  text: string
  tone: 'info' | 'error'
  /**
   * About a bookmark that was changed earlier, so the user may be anywhere by now, and has to see it.
   * This is its own text; `text` also has what was told right before it.
   */
  late?: string
  action?: { label: string; run: () => void }
}
