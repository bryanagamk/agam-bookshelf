import { onlineManager, type QueryClient } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import { ApiError, errorMessage, networkError } from '@/api/errors'
import { toast } from '@/components/toast'
import { currentUserQuery } from '@/features/auth/current-user'
import { keptAnnotations } from '@/features/offline/library'
import { setUnsavedWork } from '@/lib/unsaved-work'
import type { HighlightColor, HighlightDraft, Rect } from '../engine'
import { inOrder, isChange, overlay, slotOf, typedText } from './changes'
import { exclusive } from './exclusive'
import { LocalRecord } from './localRecord'
import { Observed } from './observed'
import type {
  Annotations,
  Attempt,
  BookAnnotations,
  Bookmark,
  BookmarkState,
  Change,
  Highlight,
  HighlightItem,
  Note,
  NoteDraft,
  NoteTarget,
  NoteText,
  Notice,
  OutboxEntry,
  PageNoteItem,
} from './types'

/** Rects of the same words differ a little with the zoom. As a fraction of the page. */
const SAME_PLACE = 0.01

function isSameText(
  a: { page: number; quote: string; rects: readonly Rect[] },
  b: { page: number; quote: string; rects: readonly Rect[] },
): boolean {
  return (
    a.page === b.page &&
    a.quote === b.quote &&
    a.rects.length === b.rects.length &&
    a.rects.every((rect, i) => rect.every((n, j) => Math.abs(n - b.rects[i][j]) < SAME_PLACE))
  )
}

const hasStatus = (error: unknown, status: number) =>
  error instanceof ApiError && !(error instanceof BookHidden) && error.status === status
/** The login page or the reload for the other account already tells the user. */
const isSessionOver = (error: unknown) => hasStatus(error, 401)
/** The server will answer the same next time. */
const isRefused = (error: unknown) =>
  error instanceof ApiError &&
  !(error instanceof BookHidden) &&
  error.status >= 400 &&
  error.status < 500 &&
  ![401, 403, 408, 429].includes(error.status)
/** No answer that says what the server did. Any other failure means that nothing has changed. */
const isUnclear = (error: unknown) =>
  !(error instanceof ApiError) ||
  error.status === 0 ||
  error.status === 408 ||
  error.status >= 500

/**
 * There is no such book, at least for this user: it was deleted, or it is private now (PRD D48). It
 * may be seen again, so this must not cost anything that is still waiting to be sent.
 */
class BookHidden extends ApiError {}

/** An unclear answer, and the server could not be asked either. */
class Unsettled extends ApiError {
  constructor(cause: unknown) {
    super({ status: 0, code: 'network_error', message: errorMessage(cause) })
  }
}

/** The server did answer, so it is not the connection. */
const isAnswered = (error: unknown) => error instanceof ApiError && error.status > 0

/** What a change to a bookmark asks for is so on the server. */
function hasState(
  { bookmarks }: BookAnnotations,
  { page, value }: Extract<Change, { kind: 'bookmark' }>,
): boolean {
  const stored = bookmarks.find((other) => other.page === page)
  return value.present ? stored?.label === value.label : !stored
}

/** The text was thrown away before it was sent. */
class Dropped extends Error {}

/** A text that the user is saving, from pressing the button until the server has answered. */
interface Save {
  body: string
  is_public: boolean
  /** What was sent for it, if that is joined with the text of another device. */
  joined?: string
  isSent: boolean
  /** Thrown away since. Then nothing more is sent. */
  isStopped: boolean
  /** Also, it was not sent before that, or what was sent is taken back. */
  isDropped: boolean
  /** The text that was waiting to be sent already, while this one has its place. */
  before?: NoteDraft
  /** That text as the user knew it: `before` also gets what another device has done since. */
  was?: NoteText
  /** The form was closed with this text in it, so the user counts on it: see `write`. */
  isClosed?: boolean
}

/** What the server has for a key: `isKnown` when an earlier request had made it. */
interface Made<T> {
  item: T
  isKnown: boolean
}

/** In characters, as the server counts them. */
export const MAX_NOTE_LENGTH = 10_000

/** The server trims the text and unifies its line ends. */
const isSameBody = (a: string, b: string) =>
  a.replace(/\r\n?/g, '\n').trim() === b.replace(/\r\n?/g, '\n').trim()

const isSameNote = (a: NoteText, b: NoteText) =>
  isSameBody(a.body, b.body) && a.is_public === b.is_public

/** This draft still has the text of that save. */
const isAbout = (save: Save | undefined, { body }: NoteDraft) =>
  save !== undefined && (save.joined ?? save.body) === body

/** Another device has changed who sees the note: neither `base` nor what was sent since explains it. */
const isChangedElsewhere = (
  stored: NoteText,
  base: NoteText | undefined,
  sent: readonly NoteText[],
) => {
  if (base && isSameNote(stored, base)) return false
  const same = sent.filter(({ body }) => isSameBody(body, stored.body))
  if (same.length > 0) return same.every((old) => old.is_public !== stored.is_public)
  return base !== undefined && isSameBody(stored.body, base.body)
}

/**
 * Who sees the note was changed here, and is not to be. When that cannot be told, because another device
 * has written another text since, it becomes private but not public: somebody might read it.
 */
const isUndone = (
  stored: NoteText,
  { is_public }: Pick<NoteText, 'is_public'>,
  sent: readonly NoteText[],
) =>
  sent.some((old) => old.is_public !== is_public && (!is_public || isSameNote(old, stored)))

/** Where the draft of a note is kept. */
const draftName = (target: NoteTarget): string =>
  target.kind === 'highlight'
    ? target.key
    : target.kind === 'note'
      ? `n${target.id}`
      : (target.draft ?? `p${target.page}`)

/** Rects as they come from the API are arrays of four numbers. */
const asRects = (rects: number[][]) => rects as unknown as Rect[]

/** Down the page; notes about a page come before what is on it. */
export const byPosition = (a: HighlightItem, b: HighlightItem) =>
  a.page - b.page || a.rects[0][1] - b.rects[0][1] || a.rects[0][0] - b.rects[0][0]

/** By client, so that every account and every test starts with its own. */
const stores = new WeakMap<QueryClient, Map<string, AnnotationStore>>()

/**
 * The one store of this tab for a book. It outlives the reader: a request may still be on its way
 * when the user comes back, and must not be sent again.
 */
export function annotationStore(
  client: QueryClient,
  userId: number,
  bookId: number,
): AnnotationStore {
  let all = stores.get(client)
  if (!all) stores.set(client, (all = new Map()))
  const name = `${userId}/${bookId}`
  let store = all.get(name)
  if (!store) all.set(name, (store = new AnnotationStore(client, userId, bookId)))
  return store
}

/**
 * The user's own annotations of one book. Changes show at once and are sent in the background, one
 * after the other for each item. The query cache holds what the server has plus changes on their
 * way.
 *
 * What is not on the server yet must not get lost, and must not arrive twice:
 * - New highlights stay in `outbox`, and the text of notes in `drafts`, until the server has
 *   confirmed exactly that. Both are on the disk before anything is sent.
 * - Without a clear answer the server may have done it or not. Then it is asked (`#settle`, `tried`,
 *   `attempt`), and until it has said so, nothing is claimed: `doubts` has what others might see.
 * - The request may even arrive after the server was asked. So everything new has a key of its own
 *   (`Sent`), by which the server knows it again. What is deleted here before the server has
 *   confirmed it is withdrawn: its key is used for something private without content, unless it has
 *   been used, and what the key stands for is deleted (`withdrawn`). So a late request is refused,
 *   what was thrown away is never sent again, and what only looks the same is left alone. Older
 *   servers ignore the keys: there, what looks the same is all there is to go by.
 * - Without a connection (`#isAway`), changes to what the server has wait in `changes`, and `view`
 *   shows them on top of the cache. `retryUnsaved` sends them. The next change of something that
 *   has one waiting goes the same way, so that they stay in order.
 * - In this tab a queue for each item, and among tabs a lock, keep an entry from being sent twice.
 */
export class AnnotationStore {
  readonly queryKey: readonly unknown[]
  readonly outbox: LocalRecord<OutboxEntry>
  readonly drafts: LocalRecord<NoteDraft>
  readonly changes: LocalRecord<Change>
  /** Keys of what may be public although the user made it private. */
  readonly doubts = new Observed<ReadonlySet<string>>(new Set())
  #onNotice: (notice: Notice) => void = () => {}
  /** A reader shows this book. */
  #isOpen = false
  /** Something is in front of its messages. */
  #isCovered = () => false
  /** The cache holds what was kept on this device, because the server could not be reached. */
  #isDetached = false
  #toldKept = false
  /** What the user was told while `changes` are being sent. */
  #told: Notice[] | null = null
  readonly #client: QueryClient
  readonly #userId: number
  readonly #bookId: number
  /** Highlights made here keep their first key. */
  readonly #ids = new Map<string, number>()
  readonly #keys = new Map<number, string>()
  /** Last operation of each item. */
  readonly #queues = new Map<string, Promise<unknown>>()
  #running = 0
  /** Changes with every operation: an answer from before one is out of date. */
  #version = 0
  #whenIdle: (() => void)[] = []
  /** Values the server has, of what is being changed. */
  readonly #confirmed = new Map<string, unknown>()
  /** Drafts of new page notes that were started in this tab, and what became of them. */
  readonly #ownDrafts = new Set<string>()
  readonly #noteIds = new Map<string, number>()
  /** Drafts that are being saved without the user. */
  readonly #restoring = new Set<string>()
  /** By the name of their draft. */
  readonly #saves = new Map<string, Set<Save>>()
  /** The last that failed, if its text has taken the place of one that was waiting. */
  readonly #failed = new Map<string, Save>()
  /** Deleted here, perhaps before the server had them. */
  readonly #removed = new Set<string>()
  /** The server is to be asked again, after an unclear answer. */
  #recheckTimer: ReturnType<typeof setTimeout> | null = null
  #rechecks = 0

  constructor(client: QueryClient, userId: number, bookId: number) {
    this.#client = client
    this.#userId = userId
    this.#bookId = bookId
    this.queryKey = ['annotations', userId, bookId]
    this.outbox = new LocalRecord<OutboxEntry>(
      userId,
      `agam.reader.highlights.${userId}.${bookId}`,
      ({ page, quote, rects, color }) =>
        typeof page === 'number' &&
        typeof quote === 'string' &&
        typeof color === 'string' &&
        Array.isArray(rects) &&
        rects.length > 0,
      // Another tab has sent it, so it is on the server now.
      () => void this.refresh(),
    )
    this.drafts = new LocalRecord<NoteDraft>(
      userId,
      `agam.reader.notes.${userId}.${bookId}`,
      ({ target, body, page }) =>
        typeof target === 'object' && typeof body === 'string' && typeof page === 'number',
      // Saved there, or taken back: what is shown here would be put back by the next that is.
      () => void this.refresh(),
    )
    this.changes = new LocalRecord<Change>(
      userId,
      `agam.reader.changes.${userId}.${bookId}`,
      isChange,
      () => void this.refresh(),
    )
    // A highlight keeps the key under which its note is waiting.
    for (const { target, highlight_id, auto } of Object.values(this.drafts.snapshot()))
      if (auto && target.kind === 'highlight') this.#rememberKey(target.key, highlight_id)
  }

  /** Where messages go: to the reader that is open. */
  listen(onNotice: (notice: Notice) => void, isCovered = () => false): () => void {
    this.#onNotice = onNotice
    this.#isCovered = isCovered
    this.#isOpen = true
    return () => {
      if (this.#onNotice !== onNotice) return
      this.#onNotice = () => {}
      this.#isOpen = false
    }
  }

  // ---- Reading --------------------------------------------------------------------------------

  /** For the reader: without a connection, what was kept with a book that is saved offline. */
  async open(signal?: AbortSignal): Promise<BookAnnotations> {
    try {
      return await this.load(signal)
    } catch (error) {
      if (!isUnclear(error) || signal?.aborted || (this.#data() && !this.#isDetached)) throw error
      const kept = await keptAnnotations(this.#userId, this.#bookId).catch(() => undefined)
      if (!kept) throw error
      this.#isDetached = true
      return this.#data() ?? kept
    }
  }

  get isDetached(): boolean {
    return this.#isDetached
  }

  /** Something is on its way: the cache may hold what the server never gets. */
  get isBusy(): boolean {
    return this.#running > 0
  }

  /** For the query: waits for changes on their way, which the answer might not contain yet. */
  async load(signal?: AbortSignal): Promise<BookAnnotations> {
    for (;;) {
      if (this.#running > 0) await new Promise<void>((resolve) => this.#whenIdle.push(resolve))
      const version = this.#version
      const data = await this.#fetch(signal)
      if (version !== this.#version) continue
      this.#isDetached = false
      this.#rechecks = 0
      if (this.#recheckTimer) clearTimeout(this.#recheckTimer)
      this.#recheckTimer = null
      this.doubts.set(new Set())
      this.#recogniseNotes(data)
      this.#clearWithdrawn(data)
      return data
    }
  }

  /**
   * The user left before a withdrawal was finished. If it still goes on in another tab, that finds it
   * deleted, which is what it wants. Whatever goes wrong: the next time is early enough.
   *
   * An older version used the key of a highlight that is still to be made. `#make` deletes that itself:
   * if it only found it deleted, it would take the highlight for deleted.
   */
  #clearWithdrawn({ highlights, page_notes }: BookAnnotations): void {
    const outbox = Object.values(this.outbox.snapshot())
    const isNeeded = ({ quote }: Highlight) =>
      outbox.some(({ idem }) => idem !== undefined && quote === withdrawn(idem))
    const old = highlights.filter((item) => isWithdrawnHighlight(item) && !isNeeded(item))
    const calls = [
      ...old.map(({ id }) => deleteHighlight(id)),
      ...page_notes.filter(isWithdrawnNote).map(({ id }) => deleteNote(id)),
    ]
    for (const call of calls) this.#send<unknown>(call).catch(() => {})
  }

  /** Asks the server now if an answer was unclear, e.g. because the connection is back. */
  recheck(): void {
    if (this.#recheckTimer || this.#isDetached) void this.refresh()
  }

  refresh(): Promise<void> {
    return this.#client.invalidateQueries({ queryKey: this.queryKey })
  }

  view(
    stored: BookAnnotations,
    outbox: Readonly<Record<string, OutboxEntry>>,
    doubts: ReadonlySet<string> = this.doubts.snapshot(),
    changes: Readonly<Record<string, Change>> = this.changes.snapshot(),
    drafts: Readonly<Record<string, NoteDraft>> = this.drafts.snapshot(),
  ): Annotations {
    const { data, exposed } = overlay(stored, changes)
    const waitingNotes = Object.values(drafts).filter((draft) => draft.auto)
    /** With the text that is waiting to be sent. */
    const noteOf = (key: string, id: number | null, note: Note | null): Note | null => {
      const draft = waitingNotes.find(
        ({ target, highlight_id }) =>
          target.kind === 'highlight' &&
          (target.key === key || (id !== null && highlight_id === id)),
      )
      return draft ? { ...(note ?? this.#newNote(draft)), body: draft.body } : note
    }
    const entries = Object.entries(outbox)
    const waiting = entries.map(([key, entry]): HighlightItem => {
      const unsure = !entry.is_public && entry.sent_public === true
      return {
        key,
        page: entry.page,
        color: entry.color,
        quote: entry.quote,
        rects: entry.rects,
        is_public: entry.is_public || unsure,
        unsure,
        note: noteOf(key, null, null),
        unsaved: entry.failed,
        restoring: entry.replaces !== undefined && !entry.failed,
      }
    })
    // Undoing a deletion has the old one until then. And although the answer got lost, the server
    // may have what is still waiting here, or was deleted here since.
    const arrived = (entry: OutboxEntry) => (entry.tried ? this.#twinIn(data, entry)?.id : undefined)
    const replaced = new Set(entries.map(([, entry]) => entry.replaces ?? arrived(entry)))
    const discardedNotes = new Set<number | undefined>()
    for (const change of Object.values(changes)) {
      if (change.kind === 'discard') replaced.add(arrived(change.entry))
      if (change.kind === 'discard-note')
        discardedNotes.add(this.#discardedNote(data, change)?.id)
    }
    const saved = data.highlights
      .filter((highlight) => !replaced.has(highlight.id) && !isWithdrawnHighlight(highlight))
      .map((highlight): HighlightItem => {
        const key = this.#keyOf(highlight.id)
        const unsure = doubts.has(key) || exposed.has(`h${highlight.id}`)
        return {
          key,
          page: highlight.page,
          color: highlight.color,
          quote: highlight.quote,
          rects: asRects(highlight.rects),
          is_public: highlight.is_public || unsure,
          unsure,
          note: noteOf(
            key,
            highlight.id,
            discardedNotes.has(highlight.note?.id) ? null : highlight.note,
          ),
          unsaved: false,
          restoring: false,
        }
      })
    const keptNotes = data.page_notes.filter(
      (note) => !discardedNotes.has(note.id) && !isWithdrawnNote(note),
    )
    const pageNotes = keptNotes.map(({ id, page, body, is_public }): PageNoteItem => {
      const unsure = doubts.has(`n${id}`) || exposed.has(`n${id}`)
      return { key: `n${id}`, id, page, body, is_public: is_public || unsure, unsure }
    })
    for (const { target, body, is_public, page, note_id } of waitingNotes) {
      if (target.kind === 'highlight') continue
      const id = target.kind === 'note' ? target.id : note_id
      const index = pageNotes.findIndex((note) => note.id === id)
      if (index >= 0) {
        const old = pageNotes[index]
        const unsure = old.unsure || (old.is_public && !is_public)
        pageNotes[index] = { ...old, body, is_public: is_public || unsure, unsure }
        if (target.kind === 'page') pageNotes[index].target = target
      } else {
        const key = `draft-${draftName(target)}`
        pageNotes.push({ key, id: 0, target, page, body, is_public, unsure: false })
      }
    }
    return {
      highlights: [...saved, ...waiting].sort(byPosition),
      pageNotes: pageNotes.sort((a, b) => a.page - b.page),
      bookmarks: data.bookmarks.toSorted((a, b) => a.page - b.page),
    }
  }

  // ---- Highlights -----------------------------------------------------------------------------

  /**
   * One highlight per draft; a selection across pages has several. Those that cannot be saved stay
   * on the page as unsaved, next to the ones that were. Text that is highlighted already only gets
   * the colour. Returns the keys in the order of the drafts.
   */
  addHighlights(drafts: readonly HighlightDraft[], color: HighlightColor): string[] {
    const present = this.#current().highlights
    const added: string[] = []
    const keys = drafts.map((draft) => {
      const same = present.find((item) => isSameText(item, draft))
      if (same) {
        this.setColor(same.key, color)
        return same.key
      }
      const key = newKey()
      added.push(key)
      this.outbox.put(key, {
        ...{ ...draft, color, is_public: false, tried: false, failed: false, idem: newIdem() },
        ...(this.#isAway && { away: true }),
      })
      return key
    })
    if (this.#isAway) {
      if (added.length > 0) this.#tellKept()
    } else if (drafts.some((draft) => this.#isDiscarding(draft))) void this.retryUnsaved()
    else void this.#createAll(added)
    return keys
  }

  /**
   * Sends what is still only on this device. `quiet`: not asked for by the user. `isBookmark`: they have
   * just changed one, or asked for all, so they are told when one still waits after this.
   */
  async retryUnsaved(quiet = false, isBookmark = !quiet): Promise<void> {
    const failure = await this.#catchUp()
    if (failure !== undefined) {
      if (isBookmark) this.#noticeUnsent(failure)
      return
    }
    // Deletions first: what was made anew since looks the same as what they are about.
    const error = await this.#sendChanges()
    const isWaiting = Object.values(this.changes.all()).some(
      (change) => change.kind === 'bookmark' && !change.failed,
    )
    if (!isWaiting) toast.dismiss(this.#lockName('unsent'))
    else if (error !== undefined && isBookmark) this.#noticeUnsent(error)
    const idle = Object.keys(this.outbox.snapshot()).filter((key) => !this.#queues.has(key))
    await this.#createAll(idle, quiet)
    for (const [name, draft] of Object.entries(this.drafts.snapshot())) {
      if (!draft.auto || this.outbox.get(name)) continue // the latter failed just now
      await this.#finishRestoring(name, quiet)
    }
    this.#toldKept = false
  }

  setColor(key: string, color: HighlightColor): void {
    this.#changeHighlight(key, { color }, 'Warna gagal diubah.')
  }

  setHighlightPublic(key: string, isPublic: boolean): void {
    this.#changeHighlight(key, { is_public: isPublic }, visibilityFailed('Highlight', isPublic))
  }

  removeHighlight(key: string): void {
    const item = this.#current().highlights.find((highlight) => highlight.key === key)
    if (!item) return
    const entry = this.outbox.get(key)
    const cached = this.#data()?.highlights.find(({ id }) => this.#keyOf(id) === key)
    let id = cached?.id
    const { page, color, quote, rects } = item
    const restore = () => {
      const again = newKey()
      this.outbox.put(again, {
        page,
        color,
        quote,
        rects,
        // Never public by mistake.
        is_public: item.is_public && !item.unsure,
        tried: entry?.tried ?? false,
        replaces: id ?? this.#ids.get(key),
        failed: false,
      })
      const target = { kind: 'highlight', key: again } as const
      if (item.note)
        this.#keep({ target, body: item.note.body, is_public: false, page, quote, auto: true })
      return async (settled: Promise<void>) => {
        await this.#enqueue(again, () => this.#create(again, settled))
        if (item.note) await this.#saveRestored(again)
      }
    }
    const text = item.note ? 'Highlight dan catatannya dihapus.' : 'Highlight dihapus.'
    const highlightId = id ?? this.#idOf(key) ?? entry?.replaces
    // Also when it was sent and may still arrive: until that is settled, this has to be on the disk.
    // And a text that waits for it goes with it.
    if (entry?.tried || this.drafts.get(key)?.auto || this.#isKept(`h${highlightId}`)) {
      this.#removed.add(key)
      this.outbox.remove(key)
      return this.#removeLater(text, {
        queue: key,
        changes: {
          ...(highlightId !== undefined && {
            [`delete.h${highlightId}`]: { kind: 'delete', of: 'h', id: highlightId },
          }),
          ...(entry?.tried && { [`discard.${key}`]: { kind: 'discard', entry } }),
        },
        drops: [`color.h${highlightId}`, `public.h${highlightId}`],
        draft: key,
        putBack: () => {
          this.#removed.delete(key)
          if (entry) this.outbox.put(key, entry)
        },
        restore,
      })
    }
    this.#removed.add(key)
    this.outbox.remove(key)
    this.#editHighlights((all) => all.filter((highlight) => highlight !== cached))
    const removal = this.#enqueue(key, async () => {
      id ??= this.#ids.get(key) ?? entry?.replaces
      if (id === undefined) return // never reached the server
      await this.#deleteHighlight(id)
    })
    this.#noticeRemoval(text, {
      removal,
      failed: 'Highlight gagal dihapus.',
      putBack: () => {
        this.#removed.delete(key)
        if (cached)
          this.#editHighlights((all) => [...all.filter((other) => other.id !== cached.id), cached])
        else if (entry) this.outbox.put(key, { ...entry, failed: true })
      },
      again: () => this.removeHighlight(key),
      restore,
      restored: item.note ? 'Highlight dan catatannya kembali.' : 'Highlight kembali.',
    })
  }

  // ---- Notes ----------------------------------------------------------------------------------

  /** The text to go on with, saved or not. */
  draftOf(target: NoteTarget): NoteDraft | undefined {
    const draft = this.drafts.get(draftName(target))
    return typedText(draft) ?? draft
  }

  /**
   * The text that waits to be sent, whatever has been typed since. When saving another one has just
   * failed, that one is not to stay: then it is the text from before.
   */
  waitingText(target: NoteTarget): NoteText | undefined {
    const place = (target.kind === 'note' && this.#waitingFor(target.id)) || target
    const name = draftName(place)
    const draft = this.drafts.get(name)
    if (!draft?.auto) return undefined
    const failed = this.#failed.get(name)
    return (failed && !failed.isClosed && isAbout(failed, draft) && failed.was) || draft
  }

  /** The user has typed something that is not saved. */
  hasTyped(target: NoteTarget): boolean {
    return typedText(this.drafts.get(draftName(target))) !== undefined
  }

  /**
   * What the form shows now; `shown` is the note as it is shown outside of it. The rule: **in the end
   * the server has what the form shows when it is closed**, as far as Simpan was pressed for it. So:
   *
   * - The text that Simpan was pressed for, once more: it stays saved, or being saved. Only what was
   *   typed since is thrown away (`#dropTyped`).
   * - Nothing, or what was there before Simpan was pressed: that is cancelled (`dropDraft`). What was
   *   there before comes back.
   * - Anything else is a draft, until Simpan is pressed for it (`putDraft`).
   */
  write(draft: NoteDraft, shown?: NoteText): void {
    const { target } = draft
    const isShown = (text?: NoteText) =>
      text !== undefined &&
      text.body === draft.body &&
      (target.kind === 'highlight' || text.is_public === draft.is_public)
    // Its text is kept there, see `saveNote`.
    const place = (target.kind === 'note' && this.#waitingFor(target.id)) || target
    const name = draftName(place)
    const old = this.drafts.get(name)
    const running = [...(this.#saves.get(name) ?? [])].findLast((save) => !save.isStopped)
    const saving = running ?? this.#failed.get(name)
    // Until it is the turn of that one, the draft still has the text from before.
    const isWaiting = old?.auto && !(running && !running.before)
    // While a text waits, that is what is shown.
    const before = saving?.was ?? (isWaiting ? undefined : (shown ?? { body: '', is_public: false }))
    if (draft.body.trim() === '') this.dropDraft(target)
    else if (isShown(saving) || (isWaiting && isShown(old))) this.#dropTyped(draft, place)
    else if (isShown(before)) this.dropDraft(target)
    else this.putDraft(draft)
  }

  /** The form is closed. What comes back when a later text is cancelled is what it showed. */
  close(target: NoteTarget): void {
    const place = (target.kind === 'note' && this.#waitingFor(target.id)) || target
    const failed = this.#failed.get(draftName(place))
    if (failed) failed.isClosed = true
  }

  /** What was typed since Simpan was pressed. The text in `draft`, for which it was, stays. */
  #dropTyped(draft: NoteDraft, place: NoteTarget): void {
    const old = this.drafts.get(draftName(place))
    if (old?.auto) this.#keep({ ...old, edit: undefined })
    else this.putDraft({ ...draft, target: place })
    if (place !== draft.target) this.drafts.remove(draftName(draft.target))
  }

  /** What the user is typing. False when it is only in memory. */
  putDraft(draft: NoteDraft): boolean {
    const old = this.drafts.get(draftName(draft.target))
    const { body, is_public } = draft
    if (old?.auto) this.#keep({ ...old, edit: { body, is_public } })
    else {
      const { note_id, highlight_id, attempt, base, sent } = old ?? {}
      this.#keep({ ...draft, note_id, highlight_id, attempt, base, sent })
    }
    return this.drafts.isPersistent
  }

  /**
   * Cancels saving, and throws away what was typed: see `write`.
   * What is waiting to be sent stays. What is only about to be sent is not sent any more, and what was
   * sent without being confirmed is taken back.
   */
  dropDraft(target: NoteTarget): void {
    const name = draftName(target)
    // Then it is saved as the new version of that one.
    const waiting = target.kind === 'note' ? this.#waitingFor(target.id) : undefined
    const key = waiting && draftName(waiting)
    if (key && (this.#saves.has(key) || this.#failed.has(key))) this.dropDraft(waiting)
    const saves = [...(this.#saves.get(name) ?? [])]
    const old = this.drafts.get(name)
    const isTakenBack = old?.auto ? this.#putBack(old, saves) : old !== undefined && this.#takeBack(old)
    for (const save of saves) {
      save.isStopped = true
      if (!save.isSent || isTakenBack) save.isDropped = true
    }
    // Otherwise `saveNote` does it: an answer that is still to come is older than what is read now.
    if (isTakenBack && saves.length === 0 && !this.#isAway) void this.retryUnsaved(true)
  }

  /** The text that was waiting before the user changed it. False when the change stays. */
  #putBack(old: NoteDraft, saves: readonly Save[]): boolean {
    const failed = this.#failed.get(draftName(old.target))
    const running =
      saves.find((save) => save.before) ?? (isAbout(failed, old) ? failed : undefined)
    const before = running && this.#withoutChange(old, running)
    if (before ?? old.edit) this.#keep({ ...(before ?? old), edit: undefined })
    return before !== undefined
  }

  /** The draft with the text from before `save`: with what another device has done since, see `#merge`. */
  #withoutChange(old: NoteDraft, { before, isSent }: Save): NoteDraft | undefined {
    if (!before) return undefined
    const { body, is_public, isRestored, base, sent } = before
    return { ...old, body, is_public, isRestored, ...(!isSent && { base, sent }) }
  }

  /** Throws a draft away, and what may have arrived of it. False when there is no such thing. */
  #takeBack(old: NoteDraft): boolean {
    const { target, attempt, base, sent } = old
    const name = draftName(target)
    this.drafts.remove(name)
    const stored = this.#storedNote(target, old)
    // It did arrive, and is shown: then it is a note like any other.
    const hasArrived = (text: NoteText) =>
      stored !== null &&
      isSameBody(stored.body, text.body) &&
      (target.kind === 'highlight' || stored.is_public === text.is_public)
    const isGone = stored === null && this.#data() !== undefined
    const isEdited = !!base && !!sent?.length && !isGone && !hasArrived(sent.at(-1)!)
    // The note as it was, unless another device has changed it since: see `#merge`.
    if (isEdited) this.#restoreNote({ ...old, ...base }, sent)
    const own = this.#storedNote(target)
    if (!attempt?.idem || (own && wasSent(attempt, own.body))) return isEdited
    // What is shown as a note of its own stays: only the draft is thrown away.
    const shown = this.#current().pageNotes.flatMap((note) => (note.target ? [] : note.id))
    const known = [...attempt.known, ...shown]
    const slots = discardNote(name, { ...old, attempt: { ...attempt, known } })
    for (const [slot, change] of Object.entries(slots)) this.changes.put(slot, change)
    return true
  }

  /** What was there replaces what was `sent`, unless a newer text for the same note does that. */
  #restoreNote(was: NoteDraft, sent: NoteText[]): void {
    const { target } = was
    const highlight_id =
      target.kind === 'highlight' ? (this.#idOf(target.key) ?? was.highlight_id) : undefined
    // After opening the app again the highlight has another key, and a draft there goes with this one.
    const place: NoteTarget =
      highlight_id === undefined ? target : { kind: 'highlight', key: this.#keyOf(highlight_id) }
    const noteId = target.kind === 'note' ? target.id : was.note_id
    const isSameNote = ({ auto, target, note_id }: NoteDraft) =>
      auto && noteId !== undefined && (target.kind === 'note' ? target.id : note_id) === noteId
    const other =
      this.drafts.get(draftName(place)) ?? Object.values(this.drafts.snapshot()).find(isSameNote)
    const all = [...(other?.sent ?? []), ...sent]
    if (other?.auto) return this.#keep({ ...other, sent: all })
    const edit = other && { body: other.body, is_public: other.is_public }
    const { attempt } = other ?? {}
    this.#keep({
      ...was,
      target: place,
      highlight_id,
      attempt,
      sent: all,
      auto: true,
      isRestored: true,
      edit,
    })
  }

  /** For a note about a page: goes on with one that was started here, or begins another. */
  newPageNote(page: number): NoteTarget {
    for (const [name, { target, auto }] of Object.entries(this.drafts.snapshot()))
      if (!auto && target.kind === 'page' && target.page === page && this.#ownDrafts.has(name)) return target
    const draft = newKey()
    this.#ownDrafts.add(draft)
    return { kind: 'page', page, draft }
  }

  /** The same draft, for the page: its highlight or note is gone. */
  asPageNote(target: NoteTarget, page: number): NoteTarget {
    return { kind: 'page', page, draft: draftName(target) }
  }

  /**
   * What a draft from an earlier visit belongs to now: its highlight may have been saved since under
   * another key, or be gone. Never takes the place of another draft.
   */
  reopenDraft(draft: NoteDraft): NoteTarget {
    const { target, page, quote, highlight_id } = draft
    const { highlights, pageNotes } = this.#current()
    if (target.kind === 'page') return target
    if (target.kind === 'note' && pageNotes.some(({ id }) => id === target.id)) return target
    if (target.kind === 'highlight') {
      if (highlights.some(({ key }) => key === target.key)) return target
      const saved = highlight_id === undefined ? null : this.#keyOf(highlight_id)
      const same =
        highlights.find(({ key }) => key === saved) ??
        highlights.find((item) => item.page === page && item.quote === quote && !item.note)
      if (same && !this.drafts.get(same.key)) {
        const moved = { kind: 'highlight', key: same.key } as const
        this.drafts.put(same.key, { ...draft, target: moved })
        this.drafts.remove(target.key)
        return moved
      }
    }
    const orphan = this.asPageNote(target, page)
    // The key belongs to the note of the highlight.
    const attempt = target.kind === 'highlight' ? undefined : draft.attempt
    const none = { base: undefined, sent: undefined }
    this.drafts.put(draftName(target), { ...draft, ...none, attempt, target: orphan })
    return orphan
  }

  /**
   * Saves a note, and drops its draft unless that has changed meanwhile. Rejects when saving fails:
   * the text must stay where the user is typing it. 409 `duplicate`: another device gave this
   * highlight a note, now loaded. 404: the highlight is gone. `dropped`: it was thrown away meanwhile,
   * and not sent. `withdrawn`: thrown away, but the server had it already. It is taken back, which
   * waits for a connection.
   */
  async saveNote(
    target: NoteTarget,
    body: string,
    isPublic: boolean,
  ): Promise<'saved' | 'kept' | 'dropped' | 'withdrawn'> {
    const waiting = target.kind === 'note' ? this.#waitingFor(target.id) : undefined
    if (waiting) {
      const result = await this.saveNote(waiting, body, isPublic)
      // What was typed since is not saved.
      const typed = this.drafts.get(draftName(target))
      const isStored = result === 'saved' || result === 'kept'
      if (typed?.body === body && typed.is_public === isPublic && isStored)
        this.drafts.remove(draftName(target))
      return result
    }
    const name = draftName(target)
    const failed = this.#failed.get(name)
    this.#failed.delete(name)
    if (this.#isAway || this.#isRemoving(target, body)) {
      this.#keepNote(target, body, isPublic)
      if (!this.#isAway) this.#sendSoon()
      return 'kept'
    }
    const save: Save = { body, is_public: isPublic, isSent: false, isStopped: false, isDropped: false }
    const saves = this.#saves.get(name) ?? new Set()
    this.#saves.set(name, saves.add(save))
    try {
      await this.#saveDraft(
        target,
        () => {
          const old = this.drafts.get(name)
          if (old?.auto) {
            // The text of a save that failed was not to stay either.
            const isOver = failed && !failed.isClosed && isAbout(failed, old)
            save.before = (isOver && this.#withoutChange(old, failed)) || old
            save.was = (isOver && failed.was) || { body: old.body, is_public: old.is_public }
            // Typed on while this one had to wait for its turn.
            const edit = old.edit && isSameNote(old.edit, { body, is_public: isPublic }) ? undefined : old.edit
            this.#keep({ ...old, body, is_public: isPublic, isRestored: undefined, edit })
          }
          return { body, is_public: isPublic }
        },
        save,
      )
    } catch (error) {
      if (!(error instanceof Dropped) && (save.isSent || !save.isDropped)) {
        // It waits now, but the user is told that it is not saved, and may still throw it away.
        if (save.before && !save.isDropped) this.#failed.set(name, { ...save, isSent: true })
        throw error
      }
      // Another tab has thrown the draft away, or it was done with it because it is saved.
      if (!save.isDropped && (await this.#isThere(target, body))) return 'saved'
      return 'dropped'
    } finally {
      saves.delete(save)
      if (saves.size === 0) this.#saves.delete(name)
      if (save.isDropped && saves.size === 0 && !this.#isAway) void this.retryUnsaved(true)
    }
    if (!save.isDropped) return 'saved'
    return save.isSent ? 'withdrawn' : 'dropped'
  }

  async #isThere(target: NoteTarget, body: string): Promise<boolean> {
    const data = await this.#fetch().catch(() => null)
    const notes =
      target.kind === 'highlight'
        ? data?.highlights.flatMap(({ id, note }) => (id === this.#idOf(target.key) && note) || [])
        : data?.page_notes.filter(({ id, page }) =>
            target.kind === 'note' ? id === target.id : page === target.page,
          )
    return notes?.some((note) => isSameBody(note.body, body)) ?? false
  }

  /** Saves a note as far as that goes without a connection. */
  #keepNote(target: NoteTarget, body: string, is_public: boolean): void {
    const name = draftName(target)
    const old = this.drafts.get(name)
    const highlight =
      target.kind === 'highlight'
        ? this.#current().highlights.find(({ key }) => key === target.key)
        : undefined
    const stored = this.#storedNote(target)
    const { body: was, is_public: wasPublic } = stored ?? { body: '', is_public: false }
    const base = old?.base ?? { body: was, is_public: wasPublic }
    if (!old?.attempt && !old?.sent && isSameBody(base.body, body) && base.is_public === is_public)
      return this.drafts.remove(name)
    const page = old?.page ?? highlight?.page ?? stored?.page ?? 1
    this.#keep({
      ...old,
      target,
      body,
      is_public,
      page: target.kind === 'page' ? target.page : page,
      quote: old?.quote ?? highlight?.quote,
      highlight_id:
        target.kind === 'highlight' ? (this.#idOf(target.key) ?? undefined) : undefined,
      auto: true,
      isRestored: undefined,
      edit: undefined,
      base,
    })
  }

  /** The note as the server has it, unless it was deleted here. `draft`: of a change that was sent. */
  #storedNote(target: NoteTarget, draft?: NoteDraft): Note | null {
    const data = this.#data()
    const noteId = target.kind === 'note' ? target.id : draft?.sent && draft.note_id
    if (!data || (target.kind === 'page' && noteId === undefined)) return null
    const now = overlay(data, this.changes.snapshot()).data
    if (target.kind !== 'highlight') return now.page_notes.find(({ id }) => id === noteId) ?? null
    const isIts = (id: number) => this.#keyOf(id) === target.key || id === draft?.highlight_id
    return now.highlights.find(({ id }) => isIts(id))?.note ?? null
  }

  #newNote({ page, is_public }: NoteDraft): Note {
    const now = new Date(0).toISOString()
    const base = { id: 0, book_id: this.#bookId, highlight_id: null, body: '' }
    return { ...base, page, is_public, created_at: now, updated_at: now }
  }

  /** The new note that is shown as this one: all changes go there, so that they stay in order. */
  #waitingFor(id: number): NoteTarget | undefined {
    return Object.values(this.drafts.snapshot()).find(
      ({ auto, target, note_id }) => auto && target.kind === 'page' && note_id === id,
    )?.target
  }

  /** A note about a page that is still waiting to be sent, or the changes to it. */
  setWaitingNotePublic(target: NoteTarget, isPublic: boolean): void {
    const draft = this.drafts.get(draftName(target))
    if (draft) this.#keep({ ...draft, is_public: isPublic, isRestored: undefined })
  }

  removeWaitingNote(target: NoteTarget): void {
    const name = draftName(target)
    const draft = this.drafts.get(name)
    if (!draft) return
    // With a key, `note_id` is only a guess, and the key tells which one it is.
    const id = draft.attempt?.idem ? undefined : draft.note_id
    this.#removeLater('Catatan dihapus.', {
      queue: name,
      changes: {
        ...(id !== undefined && { [`delete.n${id}`]: { kind: 'delete', of: 'n', id } }),
        ...discardNote(name, draft),
      },
      ...(id !== undefined && { drops: [`public.n${id}`] }),
      draft: name,
      restore: () => {
        this.#keep({ ...draft, attempt: undefined, note_id: id })
        return (settled) => this.#saveRestored(name, settled)
      },
    })
  }

  /** `read` gives what to save once it is the turn of this tab; nothing if that is not needed. */
  async #saveDraft(
    target: NoteTarget,
    read: () => Pick<NoteDraft, 'body' | 'is_public'> | undefined,
    save: Save = { body: '', is_public: false, isSent: false, isStopped: false, isDropped: false },
  ): Promise<void> {
    const name = draftName(target)
    const queue = target.kind === 'highlight' ? target.key : name
    const hadDraft = this.drafts.get(name) !== undefined
    /** Right before each request with the text. Another tab may have thrown it away as well. */
    const beforeSending = () => {
      if (save.isStopped || (hadDraft && !this.drafts.get(name))) throw new Dropped()
      save.isSent = true
    }
    await this.#enqueue(queue, () =>
      exclusive(this.#lockName(`note.${name}`), async () => {
        if (save.isDropped || (hadDraft && !this.drafts.get(name))) throw new Dropped()
        const wanted = read()
        if (!wanted) return
        if (this.#isRemoving(target, wanted.body)) throw networkError()
        const draft = this.drafts.get(name)
        // Nothing is left of what was changed here, and another device has deleted the note.
        if (draft?.auto && draft.base && isSameNote(draft.base, wanted) && this.#data())
          if (!this.#storedNote(target, draft)) return this.#finishDraft(name)
        const { body, is_public } = this.#merge(target, wanted)
        const discards = this.#discardsOf(name)
        if (target.kind === 'highlight')
          await this.#saveHighlightNote(target.key, body, beforeSending)
        else await this.#savePageNote(target, body, is_public, beforeSending)
        // Before the next tab has its turn: without the draft it has nothing to do.
        const now = this.drafts.get(name)
        // Thrown away in another tab, which takes it back. With `keep`, that is not about this text.
        const isDiscarded = this.#discardsOf(name).some(
          ([slot, change]) => !('keep' in change) && !discards.some(([old]) => old === slot),
        )
        if (isDiscarded || (now?.isRestored && !draft?.isRestored)) save.isDropped = true
        const isSame = now?.body === body && now.is_public === is_public
        // After it was thrown away, the draft is what is to be there instead, and `sent` has the text
        // that it replaces. Or it is the same text, written once more.
        if (isSame && !save.isDropped) this.#finishDraft(name)
        else if (now?.base && !(save.isDropped && now.sent))
          // What still waits is about this one, see `#storedNote`.
          this.#keep({
            ...now,
            base: { body, is_public },
            sent: now.auto ? [{ body, is_public }] : undefined,
          })
      }),
    )
  }

  /** The server has the text. What was typed since is not saved. */
  #finishDraft(name: string): void {
    this.#failed.delete(name)
    const typed = typedText(this.drafts.get(name))
    const none = {
      auto: undefined,
      isRestored: undefined,
      edit: undefined,
      base: undefined,
      sent: undefined,
    }
    if (typed?.edit) this.#keep({ ...typed, ...none })
    else this.drafts.remove(name)
  }

  /** Another device has changed the same note since this was written: then both texts are kept. */
  #merge(
    target: NoteTarget,
    wanted: Pick<NoteDraft, 'body' | 'is_public'>,
  ): Pick<NoteDraft, 'body' | 'is_public'> {
    const name = draftName(target)
    const draft = this.drafts.get(name)
    const stored = this.#storedNote(target, draft)
    if (!draft?.auto || !stored) return wanted
    const { base, attempt, sent = [] } = draft
    let { body, is_public } = wanted
    // Only what was changed here, also when that has been undone since.
    // But what was only put back does not undo what another device has done since.
    const isPutBack = draft.isRestored || (base !== undefined && isSameNote(base, wanted))
    const isTheirs = isChangedElsewhere(stored, base, sent)
    // The user has just switched that, and it was not sent yet: then it is the newest.
    const { before } = [...(this.#saves.get(name) ?? [])].find((save) => save.before) ?? {}
    const isSwitched = before !== undefined && before.is_public !== is_public
    const isChosen = isSwitched || (!isPutBack && base?.is_public !== is_public)
    const isNewer = isTheirs && (!isSwitched || sent.some((old) => isSameNote(old, wanted)))
    if (isNewer || !(isChosen || isUndone(stored, wanted, sent))) is_public = stored.is_public
    const known = [base?.body ?? '', attempt?.body ?? '', body, ...sent.map((old) => old.body)]
    const isKnown = known.some((text) => isSameBody(stored.body, text))
    // Without a change here, theirs is all there is.
    const add = (text: string, isPutBack: boolean) => (isPutBack ? stored.body : joined(stored.body, text))
    if (!isKnown) body = add(body, isPutBack || isSameBody(base?.body ?? '', body))
    // On the disk before it is sent, so that it is not merged again after a lost answer.
    const next = { body: stored.body, is_public: stored.is_public }
    const isSent = sent.some((old) => old.body === body && old.is_public === is_public)
    const all = isSent ? sent : [...sent, { body, is_public }]
    this.#keep({ ...draft, body, is_public, base: next, sent: all })
    // What another device has done stays when saving is cancelled.
    for (const save of [...(this.#saves.get(name) ?? []), this.#failed.get(name)]) {
      if (!save?.before) continue
      const { before } = save
      if (isTheirs) save.before = { ...before, is_public: stored.is_public, base: next }
      if (isKnown) continue
      const isPutBack = before.isRestored || isSameBody(before.base?.body ?? '', before.body)
      save.before = { ...save.before, body: add(before.body, isPutBack), base: next }
      if ((save.joined ?? save.body) === wanted.body) save.joined = body
    }
    return { body, is_public }
  }

  #keep(draft: NoteDraft): void {
    this.drafts.put(draftName(draft.target), draft)
  }

  setPageNotePublic(id: number, isPublic: boolean): void {
    const draft = Object.values(this.drafts.snapshot()).find(
      ({ auto, target, note_id }) =>
        auto && (target.kind === 'note' ? target.id : note_id) === id,
    )
    if (draft) {
      this.#keep({ ...draft, is_public: isPublic, isRestored: undefined })
      return this.#sendSoon()
    }
    if (this.#isKept(`n${id}`)) return this.#keepPublic('n', id, isPublic)
    this.#change({
      name: `n${id}.is_public`,
      queue: `n${id}`,
      read: () => this.#data()?.page_notes.find((note) => note.id === id)?.is_public,
      write: (is_public) =>
        this.#editPageNotes((all) =>
          all.map((note) => (note.id === id ? { ...note, is_public } : note)),
        ),
      value: isPublic,
      send: () => this.#patchNote(id, { is_public: isPublic }),
      stored: ({ page_notes }) => page_notes.find((note) => note.id === id)?.is_public,
      visibilityOf: `n${id}`,
      gone: () => this.#editPageNotes((all) => all.filter((note) => note.id !== id)),
      goneText: 'Catatan ini sudah dihapus di perangkat lain.',
      failed: visibilityFailed('Catatan', isPublic),
    })
  }

  removePageNote(id: number): void {
    const note = this.#data()?.page_notes.find((other) => other.id === id)
    if (!note) return
    const waiting = this.#waitingFor(id)
    if (waiting) return this.removeWaitingNote(waiting)
    const { page } = note
    const draft = this.drafts.get(`n${id}`)
    const { body, is_public: wasPublic } = draft?.auto ? draft : note
    const is_public = wasPublic && !this.doubts.snapshot().has(`n${id}`)
    const restore = () => {
      const name = newKey()
      const target = { kind: 'page', page, draft: name } as const
      // If the note is still there after all, it is only changed to the same.
      this.#keep({ target, body, is_public, page, note_id: id, auto: true })
      return (settled: Promise<void>) => this.#saveRestored(name, settled)
    }
    if (draft?.auto || this.#isKept(`n${id}`)) {
      return this.#removeLater('Catatan dihapus.', {
        queue: `n${id}`,
        changes: {
          [`delete.n${id}`]: { kind: 'delete', of: 'n', id },
          ...(draft?.auto && discardNote(`n${id}`, draft)),
        },
        drops: [`public.n${id}`],
        draft: `n${id}`,
        restore,
      })
    }
    this.#editPageNotes((all) => all.filter((other) => other.id !== id))
    this.#noticeRemoval('Catatan dihapus.', {
      removal: this.#enqueue(`n${id}`, () => this.#deleteNote(id)),
      failed: 'Catatan gagal dihapus.',
      putBack: () => this.#editPageNotes((all) => [...all.filter((o) => o.id !== id), note]),
      again: () => this.removePageNote(id),
      restore,
      restored: 'Catatan kembali.',
    })
  }

  /** Only the note; the highlight stays. */
  removeHighlightNote(key: string): void {
    const item = this.#current().highlights.find((highlight) => highlight.key === key)
    const note = item?.note
    if (!note) return
    const restore = () => {
      const target = { kind: 'highlight', key } as const
      const { body, page } = note
      // Somebody who is quick may be writing a new one already.
      if (!this.draftOf(target))
        this.#keep({
          target,
          body,
          is_public: false,
          page,
          quote: item.quote,
          highlight_id: note.highlight_id ?? undefined,
          auto: true,
        })
      return (settled: Promise<void>) => this.#saveRestored(key, settled)
    }
    const draft = this.drafts.get(key)
    if (draft?.auto || this.#isKept(`n${note.id}`)) {
      return this.#removeLater('Catatan dihapus.', {
        queue: key,
        changes: {
          ...(note.id > 0 && { [`delete.n${note.id}`]: { kind: 'delete', of: 'n', id: note.id } }),
          ...(draft?.auto && discardNote(key, draft)),
        },
        draft: key,
        restore,
      })
    }
    this.#setHighlightNote(key, null)
    this.#noticeRemoval('Catatan dihapus.', {
      removal: this.#enqueue(key, () => this.#deleteNote(note.id)),
      failed: 'Catatan gagal dihapus.',
      putBack: () => this.#setHighlightNote(key, note),
      again: () => this.removeHighlightNote(key),
      restore,
      restored: 'Catatan kembali.',
    })
  }

  // ---- Bookmarks ------------------------------------------------------------------------------

  addBookmark(page: number, label = ''): void {
    if (this.#isKept(`b${page}`)) {
      const kept = this.changes.get(`bookmark.b${page}`)
      const hasFailed = kept?.kind === 'bookmark' && kept.failed
      const shown = this.#current().bookmarks.find((bookmark) => bookmark.page === page)
      // Trying again what failed earlier: it was given a label since.
      if (shown?.label && !hasFailed) return this.#sendSoon(true)
      return this.#keepBookmark(page, { present: true, label })
    }
    const present = this.#data()?.bookmarks.find((bookmark) => bookmark.page === page)
    if (present) {
      if (label !== '' && present.label === '') this.setBookmarkLabel(page, label)
      return
    }
    const slot = `bookmark.b${page}`
    const value = { present: true, label }
    // On the disk before it is sent, with its key: see `Sent`.
    const was = { present: false, label: '' }
    this.changes.put(slot, { kind: 'bookmark', page, value, was, idem: newIdem() })
    /** Of the label, when the bookmark is there. A lost connection is not worth a message of its own. */
    let failure: unknown
    this.#enqueue(`b${page}`, async () => {
      const change = this.changes.get(slot)
      // Taken back, or sent together with other changes meanwhile.
      if (change?.kind !== 'bookmark' || !change.value.present) return
      await this.#settle(
        () =>
          this.#sendBookmark(slot, change, undefined).catch((error: unknown) => {
            failure = error
            throw error
          }),
        ({ bookmarks }) => bookmarks.some((other) => other.page === page),
      )
    }).then(
      () => {
        // There is one, but perhaps without the label, or of another device: ours may still arrive.
        if (this.changes.get(slot)) this.#sendSoon(isAnswered(failure))
      },
      (error: unknown) => {
        if (isSessionOver(error)) return // waits for its user
        const now = this.changes.get(slot)
        if (now?.kind === 'bookmark' && JSON.stringify(now.value) === JSON.stringify(value)) {
          // It is there, and only its label has to wait: see `#sendBookmark`.
          if (label !== '' && now.sent?.includes(label) && !isRefused(error)) {
            if (isAnswered(failure)) this.#noticeUnsent(error)
            return
          }
          // The user is told that it failed, so it should not arrive after that. If it does, it still
          // gets its label.
          if (isRefused(error)) this.changes.remove(slot)
          else this.changes.put(slot, { ...now, value: { present: false, label }, failed: true })
        }
        this.#noticeFailure('Bookmark gagal disimpan.', error, () => this.addBookmark(page, label))
      },
    )
  }

  removeBookmark(page: number): void {
    const old = this.#current().bookmarks.find((other) => other.page === page)
    if (!old) return
    const value = { present: false, label: '' }
    if (this.#isKept(`b${page}`)) this.#keepBookmark(page, value, true)
    else this.#changeBookmark(old, value, 'Bookmark gagal dihapus.')
    const run = () => this.addBookmark(page, old.label)
    const text = `Bookmark halaman ${page} dihapus.`
    this.#onNotice({ tone: 'info', text, action: { label: 'Urungkan', run } })
  }

  setBookmarkLabel(page: number, label: string): void {
    // Deleted in another tab meanwhile, perhaps.
    const old = this.#current().bookmarks.find((other) => other.page === page)
    if (!old) return
    const value = { present: true, label }
    if (this.#isKept(`b${page}`)) this.#keepBookmark(page, value, true)
    else if (old.label !== label) this.#changeBookmark(old, value, 'Label gagal disimpan.')
  }

  /**
   * Sent at once, but on the disk before that, like a new one. So whatever becomes of the request, it is
   * known which labels are of this device: see `isTheirLabel`. Without an answer it waits in `changes`.
   */
  #changeBookmark({ id, page, label }: Bookmark, value: BookmarkState, failed: string): void {
    const slot = `bookmark.b${page}`
    const was = { present: true, label }
    this.changes.put(slot, { kind: 'bookmark', page, id, value, was })
    this.#enqueue(`b${page}`, async () => {
      const change = this.changes.get(slot)
      // Taken back, or sent together with other changes meanwhile.
      if (change?.kind !== 'bookmark') return
      const stored = this.#data()?.bookmarks.find((other) => other.page === page)
      await this.#settle(
        () => this.#sendBookmark(slot, change, stored),
        (data) => hasState(data, change),
      )
    }).then(
      () => {
        if (this.changes.get(slot)) this.#sendSoon()
      },
      (error: unknown) => {
        const now = this.changes.get(slot)
        // Another one has taken its place, and is sent after this: see `#keepBookmark`.
        if (now?.kind !== 'bookmark' || JSON.stringify(now.value) !== JSON.stringify(value)) return
        if (!isRefused(error)) {
          if (this.#isAway) this.#tellKept()
          else this.#noticeUnsent(error)
          return
        }
        this.changes.remove(slot)
        if (hasStatus(error, 404)) {
          this.#editBookmarks((all) => all.filter((other) => other.page !== page))
          const text = 'Bookmark ini sudah dihapus di perangkat lain.'
          this.#onNotice({ tone: 'info', text })
        } else this.#noticeFailure(failed, error, () => {})
      },
    )
  }

  // ---- Without a connection -------------------------------------------------------------------

  get #isAway(): boolean {
    return !onlineManager.isOnline() || this.#isDetached
  }

  /** A change of this goes to `changes`: there is no connection, or an earlier one waits there. */
  #isKept(name: string): boolean {
    return (
      this.#isAway ||
      Object.keys(this.changes.snapshot()).some((slot) => slot.endsWith(`.${name}`))
    )
  }

  /** Its deletion waits, and goes by the text: a new one has to wait until that is done. */
  #isDiscarding(draft: HighlightDraft): boolean {
    return Object.values(this.changes.snapshot()).some(
      (change) => change.kind === 'discard' && isSameText(change.entry, draft),
    )
  }

  /** Notes that were made from this draft, and are still to be deleted. */
  #discardsOf(name: string): [string, Change][] {
    return Object.entries(this.changes.all()).filter(
      ([slot]) => slot.startsWith('discard-note') && slot.endsWith(`.${name}`),
    )
  }

  /** An earlier note in the same place is still to be deleted, and would be taken for this one. */
  #isRemoving(target: NoteTarget, body: string): boolean {
    const changes = this.changes.snapshot()
    const isDiscarded = this.#discardsOf(draftName(target)).length > 0
    if (target.kind === 'highlight') {
      const data = this.#data()
      const old = data?.highlights.find(({ id }) => this.#keyOf(id) === target.key)
      /** Also from before the app was opened again: the highlight had another key then. */
      const isLeaving = (change: Change) =>
        change.kind === 'discard-note' && this.#discardedNote(data!, change)?.id === old?.note?.id
      return (
        isDiscarded ||
        (old !== undefined && `delete.h${old.id}` in changes) ||
        (old?.note != null &&
          (`delete.n${old.note.id}` in changes || Object.values(changes).some(isLeaving)))
      )
    }
    const page = target.kind === 'page' ? target.page : undefined
    return Object.values(changes).some(
      (change) =>
        change.kind === 'discard-note' &&
        change.draft.target.kind !== 'highlight' &&
        change.draft.page === page &&
        isSameBody(change.draft.attempt?.body ?? '', body),
    )
  }

  #tellKept(): void {
    if (!this.#isAway || this.#toldKept) return
    this.#toldKept = true
    this.#onNotice({ tone: 'info', text: KEPT })
  }

  /** The connection may be back already. `isBookmark`: see `retryUnsaved`. */
  #sendSoon(isBookmark = false): void {
    if (this.#isAway) this.#tellKept()
    else void this.retryUnsaved(true, isBookmark)
  }

  #keepChange(change: Extract<Change, { was: unknown }>): void {
    const slot = slotOf(change)
    const isSame = JSON.stringify(change.value) === JSON.stringify(change.was)
    if (isSame && !change.sent && !change.tried) this.changes.remove(slot)
    else this.changes.put(slot, change)
    this.#sendSoon(change.kind === 'bookmark')
  }

  #keepPublic(of: 'h' | 'n', id: number, value: boolean): void {
    const old = this.changes.get(`public.${of}${id}`)
    const list = of === 'h' ? this.#data()?.highlights : this.#data()?.page_notes
    const item = list?.find((other) => other.id === id)
    if (!item) return
    const kept = old?.kind === 'public' ? old : undefined
    this.#keepChange({ was: item.is_public, ...kept, kind: 'public', of, id, value })
  }

  #keepColor(id: number, value: HighlightColor): void {
    const old = this.changes.get(`color.h${id}`)
    const item = this.#data()?.highlights.find((other) => other.id === id)
    if (!item) return
    const kept = old?.kind === 'color' ? old : undefined
    this.#keepChange({ was: item.color, ...kept, kind: 'color', id, value })
  }

  /** `isShown`: the user changes the one that is shown, and does not set a new one. */
  #keepBookmark(page: number, value: BookmarkState, isShown = false): void {
    const old = this.changes.get(`bookmark.b${page}`)
    const item = this.#data()?.bookmarks.find((other) => other.page === page)
    const kept = old?.kind === 'bookmark' ? old : undefined
    // After a failure that is what the server has.
    const shown = isShown && kept?.failed && item
    this.#keepChange({
      was: { present: item !== undefined, label: item?.label ?? '' },
      // One that has come since `kept` is of another device, unless its key says otherwise.
      ...(kept ?? { id: item?.id, ...(!item && { idem: newIdem() }) }),
      ...(shown && {
        ...{ id: shown.id, was: { present: true, label: shown.label }, removed: undefined },
      }),
      failed: undefined,
      away: this.#isAway || undefined,
      kind: 'bookmark',
      page,
      value,
    })
  }

  /** Deletes at once here, and on the server when that is possible. */
  #removeLater(
    text: string,
    options: {
      queue: string
      changes: Record<string, Change>
      /** Changes that no longer matter. */
      drops?: string[]
      /** Its text goes with it, unless the user has not saved that. */
      draft: string
      putBack?: () => void
      /** As in `#noticeRemoval`, for when the server has done it already. */
      restore: () => (settled: Promise<void>) => Promise<void>
    },
  ): void {
    const { putBack, restore } = options
    const old = (options.drops ?? []).map((slot) => [slot, this.changes.get(slot)] as const)
    const draft = this.drafts.get(options.draft)
    old.forEach(([slot]) => this.changes.remove(slot))
    if (draft?.auto) this.drafts.remove(options.draft)
    if (draft?.edit) {
      const { target, page, quote, highlight_id, edit } = draft
      this.#keep({ target, page, quote, highlight_id, ...edit })
    }
    const slots = Object.keys(options.changes)
    slots.forEach((slot) => this.changes.put(slot, options.changes[slot]))
    const undo = () => {
      const isWaiting = slots.every((slot) => {
        const change = this.changes.get(slot)
        return change && !change.tried
      })
      slots.forEach((slot) => {
        // What was sent before may still arrive. What is restored is a new one.
        if (isWaiting || !keyOf(this.changes.get(slot))) this.changes.remove(slot)
      })
      if (isWaiting) {
        old.forEach(([slot, change]) => change && this.changes.put(slot, change))
        if (draft?.auto) this.drafts.put(options.draft, draft)
        putBack?.()
        return
      }
      const send = restore()
      if (this.#isAway) return
      send(this.#queues.get(options.queue)?.then(() => {}) ?? Promise.resolve()).catch(
        (error: unknown) =>
          this.#noticeFailure('Belum dikembalikan di server.', error, () => {
            void this.retryUnsaved()
          }),
      )
    }
    this.#onNotice({ tone: 'info', text, action: { label: 'Urungkan', run: undo } })
    if (!this.#isAway) void this.retryUnsaved(true)
  }

  /**
   * Before sending what was changed without a connection: what the server has now. Gives the error
   * when it cannot be reached, or the book is gone.
   */
  async #catchUp(): Promise<unknown> {
    const isNeeded =
      Object.keys(this.changes.snapshot()).length > 0 ||
      Object.values(this.outbox.snapshot()).some(({ away }) => away ?? !this.#data()) ||
      Object.values(this.drafts.snapshot()).some((draft) => draft.auto && (draft.base ?? !this.#data()))
    if (!isNeeded) return undefined
    try {
      await this.#client.fetchQuery({
        queryKey: this.queryKey,
        queryFn: ({ signal }) => this.load(signal),
        staleTime: 0,
        networkMode: 'always',
      })
      // It may have been the reader asking, which is content with what is on this device.
      return this.#isDetached ? networkError() : undefined
    } catch (error) {
      return error
    }
  }

  /** Sends `changes`, one after the other. Those that cannot be sent now stay: then it gives the error. */
  async #sendChanges(): Promise<unknown> {
    if (Object.keys(this.changes.snapshot()).length === 0) return undefined
    return exclusive(this.#lockName('changes'), async () => {
      this.#told = []
      try {
        // Another tab may have sent some, so this cannot be older than the lock.
        const data = await this.#fetch()
        for (const slot of inOrder(this.changes.snapshot())) {
          const change = this.changes.get(slot)
          if (!change) continue
          try {
            await this.#enqueue(queueOf(slot, change, (id) => this.#keyOf(id)), async () => {
              const now = this.changes.get(slot)
              if (!now) return
              // What was before it in the queue may have done a part: then `data` is out of date.
              const isSame = JSON.stringify(now) === JSON.stringify(change)
              const before = isSame ? data : await this.#fetch()
              if (now.kind !== 'bookmark') return this.#sendChange(slot, now, before)
              let after: BookAnnotations | undefined
              await this.#settle(
                () => this.#sendChange(slot, now, before),
                (stored) => {
                  after = stored
                  return hasState(stored, now)
                },
              )
              // Only the answer was lost. Here and not by `#sendSoon`, which might go on forever.
              const left = this.changes.get(slot)
              if (after && left) await this.#sendChange(slot, left, after)
            })
          } catch (error) {
            if (hasStatus(error, 404)) this.#changeIsGone(slot, change)
            else if (isRefused(error)) {
              this.changes.remove(slot)
              const text = `Satu perubahan tidak bisa disimpan. ${errorMessage(error)}`
              this.#tell({ tone: 'error', text })
            } else return error
          }
        }
        return undefined
      } catch (error) {
        return error
      } finally {
        this.#told = null
      }
    })
  }

  async #sendChange(slot: string, change: Change, data: BookAnnotations): Promise<void> {
    const mark = (part: object) => this.#markChange(slot, part)
    switch (change.kind) {
      case 'color': {
        const { id, value } = change
        const item = data.highlights.find((other) => other.id === id)
        if (!item) return this.#changeIsGone(slot, change)
        const isOurs = mayReplace(item.color, change)
        if (isOurs && item.color !== value) {
          mark({ sent: withValue(change.sent, value) })
          await this.#patchHighlight(id, { color: value })
        }
        const color = isOurs ? value : item.color
        this.#editHighlights((all) => all.map((o) => (o.id === id ? { ...o, color } : o)))
        return this.#finishChange(slot, value)
      }
      case 'public': {
        const { id, of, value } = change
        const list: readonly { id: number; is_public: boolean }[] =
          of === 'h' ? data.highlights : data.page_notes
        const item = list.find((other) => other.id === id)
        if (!item) return this.#changeIsGone(slot, change)
        const isOurs = mayReplace(item.is_public, change)
        if (isOurs && item.is_public !== value) {
          mark({ sent: withValue(change.sent, value) })
          if (of === 'h') await this.#patchHighlight(id, { is_public: value })
          else await this.#patchNote(id, { is_public: value })
        }
        const is_public = isOurs ? value : item.is_public
        if (of === 'h')
          this.#editHighlights((all) => all.map((o) => (o.id === id ? { ...o, is_public } : o)))
        else this.#editPageNotes((all) => all.map((o) => (o.id === id ? { ...o, is_public } : o)))
        return this.#finishChange(slot, value)
      }
      case 'delete': {
        const { id, of } = change
        const exists = ({ highlights, page_notes }: BookAnnotations) =>
          of === 'h'
            ? highlights.some((other) => other.id === id)
            : [...page_notes, ...highlights.map(({ note }) => note)].some((note) => note?.id === id)
        if (exists(data)) {
          mark({ tried: true })
          if (of === 'n') await this.#deleteNote(id)
          else await this.#deleteHighlight(id)
        }
        // What is discarded later goes by the text, and must not find this one.
        if (of === 'h') data.highlights = data.highlights.filter((other) => other.id !== id)
        else data.page_notes = data.page_notes.filter((other) => other.id !== id)
        if (of === 'h') this.#editHighlights((all) => all.filter((other) => other.id !== id))
        else this.#dropNote(id)
        return this.changes.remove(slot)
      }
      case 'bookmark':
        return this.#sendBookmark(
          slot,
          change,
          data.bookmarks.find((other) => other.page === change.page),
        )
      case 'discard': {
        const { entry } = change
        const { idem } = entry
        mark({ tried: true })
        let id: number | undefined
        if (idem && (await this.#knowsKeys()))
          id = await this.#useUp(this.#postHighlight(idem, emptyHighlight(idem))).then(
            (made) => made?.item.id,
            (error: unknown) => {
              // Withdrawn already, for a twin.
              if (!isUsedOtherwise(error)) throw error
              return undefined
            },
          )
        else id = this.#twinIn(data, entry)?.id
        if (id !== undefined) await this.#deleteHighlight(id)
        this.#editHighlights((all) => all.filter((other) => other.id !== id))
        this.changes.remove(slot)
        return void this.refresh()
      }
      case 'discard-note': {
        const { draft, keep } = change
        const { attempt } = draft
        const idem = attempt?.idem
        mark({ tried: true })
        let note: Note | undefined
        if (idem && (await this.#knowsKeys())) {
          note = (await this.#useUp(this.#postNote(idem, emptyNote(idem))))?.item
          // Changed since on another device: that stays, and a late request does no harm.
          if (note && note.body !== withdrawn(idem) && !wasSent(attempt, note.body)) note = undefined
        } else note = this.#discardedNote(data, change)
        if (note && note.id !== keep && !draft.attempt?.known.includes(note.id)) {
          const { id } = note
          await this.#deleteNote(id)
          this.#dropNote(id)
          data.page_notes = data.page_notes.filter((other) => other.id !== id)
        }
        this.changes.remove(slot)
        return void this.refresh()
      }
    }
  }

  /** Not of what the user has chosen since. */
  #markChange(slot: string, part: object): void {
    const now = this.changes.get(slot)
    if (now) this.changes.put(slot, { ...now, ...part })
  }

  /** What a deleted draft became on the server, although the answer got lost. */
  #discardedNote(
    data: BookAnnotations,
    { draft, keep }: Extract<Change, { kind: 'discard-note' }>,
  ): Note | undefined {
    const { target, attempt, highlight_id, page } = draft
    if (!attempt) return undefined
    if (target.kind !== 'highlight') return findArrived(data, page, attempt)
    const id = highlight_id ?? this.#idOf(target.key)
    const note = data.highlights.find((other) => other.id === id)?.note
    return note && note.id !== keep && wasSent(attempt, note.body) ? note : undefined
  }

  /** `stored`: what the server has on this page. */
  async #sendBookmark(
    slot: string,
    change: Extract<Change, { kind: 'bookmark' }>,
    stored: Bookmark | undefined,
  ): Promise<void> {
    const { page, value, was, id, tried, removed } = change
    let { idem, sent = [] } = change
    const mark = (part: object) => this.#markChange(slot, part)
    /** What the key stood for, although it was to be withdrawn. */
    let ours: Bookmark | undefined
    /** Null: what the key stood for was deleted, or it was withdrawn. */
    const post = async (key: string) => {
      const onDisk = this.changes.stored(slot)
      this.#requireStored(onDisk && { idem: keyOf(onDisk) }, key)
      return this.#postBookmark(key, page).catch(async (error: unknown) => {
        if (!isUsedOtherwise(error)) throw error
        // Set again while it was being withdrawn: what is left of that has to go.
        const made = await this.#useUp(this.#postNote(key, emptyNote(key)))
        if (made) await this.#deleteNote(made.item.id)
        return null
      })
    }
    /** Withdraws the key, or gives the bookmark that it stands for already. */
    const withdraw = async (key: string) =>
      (await this.#withdraw(key)) ? undefined : (await post(key))?.item
    if (!value.present) {
      mark({ tried: true, removed: true })
      // Another one, that somebody made on another device since, stays.
      if (stored && stored.id === id && !isTheirLabel(stored.label, change)) {
        await this.#deleteBookmark(stored.id)
        stored = undefined
      }
      if (idem && (await this.#knowsKeys())) ours = await withdraw(idem)
      else if (tried) ours = stored
      // On a page with a bookmark, sending ours has made none. Its label tells whose it is. And after
      // a failure nobody has asked to delete anything.
      if (ours && !change.failed && sent.includes(ours.label)) {
        await this.#deleteBookmark(ours.id)
        if (stored?.id === ours.id) stored = undefined
      } else stored ??= ours
    } else if (stored) {
      // It may be another one than was sent. Then that one must not come back after this is deleted.
      if (idem && tried) stored = (await post(idem))?.item ?? stored
    } else {
      // Unless it was deleted here, and set again before the server had answered.
      if (was.present && id !== undefined && !removed) {
        // Set here before that one was seen: it must not arrive now.
        if (idem && tried && (await this.#knowsKeys())) stored = await withdraw(idem)
        if (!stored) return this.#changeIsGone(slot, change)
      }
      while (!stored) {
        idem ??= newIdem()
        // Without the label: there may be one of another device by now.
        sent = withValue(sent, '')
        mark({ id: undefined, idem, tried: true, sent })
        stored = (await post(idem))?.item
        if (stored) break
        // Deleted: here, or on another device. There it stays so, unless that would lose a text.
        if (!removed && value.label === '') return this.#changeIsGone(slot, change)
        idem = undefined
      }
    }
    const { label } = value
    const isLate = change.failed && ours !== undefined && label !== ''
    const isWanted =
      (value.present || isLate) && (label !== was.label || sent.some((old) => old !== label))
    const now = this.changes.get(slot)
    /** Then `#finishBookmark` leaves the new state to be sent, or to be told about. */
    const isChangedSince =
      now?.kind === 'bookmark' && JSON.stringify(now.value) !== JSON.stringify(value)
    if (stored && stored.label !== label && !isChangedSince) {
      if (isTheirLabel(stored.label, { was, sent })) {
        const isDeletion = !value.present && !change.failed
        // Setting a new one without a label asks for nothing that is refused with this.
        const isDenied = isDeletion || (isWanted && (label || was.label) !== '')
        if (isDenied) this.#tell({ tone: 'info', text: labelStays(stored, value) }, true)
      } else if (isWanted) {
        const bookmarkId = stored.id
        mark({ tried: true, sent: withValue(sent, label) })
        await this.#send(() =>
          api.PATCH('/api/bookmarks/{bookmarkId}', {
            params: { path: { bookmarkId } },
            body: { label },
          }),
        )
        stored = { ...stored, label }
      }
    }
    this.#finishBookmark(slot, change, stored)
  }

  /** The server has `next` now, after `change` was sent. */
  #finishBookmark(
    slot: string,
    { page, value }: Extract<Change, { kind: 'bookmark' }>,
    next: Bookmark | undefined,
  ): void {
    this.#editBookmarks((all) => [
      ...all.filter((other) => other.page !== page),
      ...(next ? [next] : []),
    ])
    const now = this.changes.get(slot)
    if (now?.kind !== 'bookmark') return
    if (JSON.stringify(now.value) === JSON.stringify(value)) this.changes.remove(slot)
    else {
      // Changed once more while it was on its way.
      const stored = next?.label ?? ''
      // The user has not seen one of another device yet.
      const label = isTheirLabel(stored, now) ? now.was.label : stored
      const was = { present: next !== undefined, label }
      const { value, away } = now
      this.changes.put(slot, { kind: 'bookmark', page, id: next?.id, value, was, away })
    }
  }

  /** The server has this value. The user may have chosen another one since. */
  #finishChange(slot: string, value: unknown): void {
    const now = this.changes.get(slot)
    if (now?.kind !== 'color' && now?.kind !== 'public') return
    if (now.value === value) this.changes.remove(slot)
    else this.changes.put(slot, { ...now, was: value, sent: undefined } as Change)
  }

  #changeIsGone(slot: string, change: Change): void {
    this.changes.remove(slot)
    if (change.kind === 'color' || (change.kind === 'public' && change.of === 'h')) {
      const { id } = change
      this.#editHighlights((all) => all.filter((other) => other.id !== id))
      this.changes.remove(`color.h${id}`)
      this.changes.remove(`public.h${id}`)
    } else if (change.kind === 'public')
      this.#editPageNotes((all) => all.filter((other) => other.id !== change.id))
    else if (change.kind === 'bookmark')
      this.#editBookmarks((all) => all.filter((other) => other.page !== change.page))
    else return // deleted, as it should be
    const what =
      change.kind === 'bookmark'
        ? `Bookmark halaman ${change.page}`
        : change.kind === 'public' && change.of === 'n'
          ? 'Catatan'
          : 'Highlight'
    const when = change.kind === 'bookmark' && !change.away ? '' : ' saat offline'
    const text = `${what} yang Anda ubah${when} sudah dihapus di perangkat lain.`
    this.#tell({ tone: 'info', text }, change.kind === 'bookmark')
  }

  /**
   * Also when no reader is open. `isBookmark`: it was changed earlier, so the user may be anywhere by
   * now, and has to see this.
   */
  #tell(notice: Notice, isBookmark = false): void {
    if (this.#isOpen && !(isBookmark && this.#isCovered())) {
      // The reader shows one message at a time, and none of these may be missed.
      const all = [...(this.#told ?? []), notice]
      if (this.#told) this.#told = all
      const tone = all.some((each) => each.tone === 'error') ? 'error' : 'info'
      const text = [...new Set(all.map((each) => each.text))].join(' ')
      this.#onNotice({ tone, text })
    } else if (notice.tone === 'error') toast.error(notice.text)
    else toast.info(notice.text)
  }

  #deleteHighlight(highlightId: number): Promise<void> {
    return this.#delete(
      deleteHighlight(highlightId),
      ({ highlights }) => highlights.some((other) => other.id === highlightId),
    )
  }

  #deleteBookmark(bookmarkId: number): Promise<void> {
    return this.#delete(
      () => api.DELETE('/api/bookmarks/{bookmarkId}', { params: { path: { bookmarkId } } }),
      ({ bookmarks }) => bookmarks.some((other) => other.id === bookmarkId),
    )
  }

  #rememberKey(key: string, id: number | undefined): void {
    if (id === undefined || this.#ids.has(key)) return
    this.#ids.set(key, id)
    this.#keys.set(id, key)
  }

  // ---- Sending --------------------------------------------------------------------------------

  async #fetch(signal?: AbortSignal): Promise<BookAnnotations> {
    try {
      return await unwrap(
        api.GET('/api/books/{bookId}/annotations', {
          params: { path: { bookId: this.#bookId } },
          signal,
        }),
      )
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404) throw error
      const { status, code, message, details } = error
      throw new BookHidden({ status, code, message, details })
    }
  }

  /** The client checks the session, but not whose annotation this is: the account may have changed. */
  async #send<T>(
    call: () => Promise<{ data?: T; error?: unknown; response: Response }>,
  ): Promise<T> {
    if (this.#client.getQueryData(currentUserQuery.queryKey)?.id !== this.#userId) {
      throw new ApiError({ status: 401, code: 'session_changed', message: 'Akun sudah berganti.' })
    }
    try {
      return await unwrap(call())
    } catch (error) {
      if (hasStatus(error, 404)) {
        // Of the annotation, or of the whole book?
        await this.#fetch().catch((reason: unknown) => {
          if (reason instanceof BookHidden) throw reason
        })
      }
      throw error
    }
  }

  /**
   * Makes something new, or finds what an earlier request with the same key made. Null when that was
   * deleted since: then nothing is made.
   */
  async #sendOnce<T>(
    call: () => Promise<{ data?: T; error?: unknown; response: Response }>,
  ): Promise<Made<T> | null> {
    let status = 0
    try {
      const item = await this.#send(async () => {
        const answer = await call()
        status = answer.response.status
        return answer
      })
      return { item, isKnown: status === 200 }
    } catch (error) {
      if (hasStatus(error, 410)) return null
      throw error
    }
  }

  #postHighlight(idem: string, { page, color, quote, rects, is_public }: OutboxEntry) {
    return this.#sendOnce(() =>
      api.POST('/api/highlights', {
        params: { header: { 'Idempotency-Key': idem } },
        body: { book_id: this.#bookId, page, color, quote, rects, is_public },
      }),
    )
  }

  #postNote(
    idem: string,
    note: { highlight_id?: number; page?: number; body: string; is_public?: boolean },
  ) {
    return this.#sendOnce(() =>
      api.POST('/api/notes', {
        params: { header: { 'Idempotency-Key': idem } },
        body: { book_id: this.#bookId, ...note },
      }),
    )
  }

  /** Never with a label, which would replace that of another device. */
  #postBookmark(idem: string, page: number) {
    return this.#sendOnce(() =>
      api.POST('/api/bookmarks', {
        params: { header: { 'Idempotency-Key': idem } },
        body: { book_id: this.#bookId, page },
      }),
    )
  }

  /**
   * Whether the server knows keys. Older ones ignore them, and would make a second one of what did
   * arrive. This request is invalid for both, so nothing is made; only a newer one names the key.
   * Any other answer tells nothing, and rejects like a broken connection.
   */
  async #knowsKeys(): Promise<boolean> {
    try {
      await this.#send(() =>
        api.POST('/api/bookmarks', {
          params: { header: { 'Idempotency-Key': '-' } },
          body: { book_id: this.#bookId, page: 0 },
        }),
      )
    } catch (error) {
      const fields = invalidFields(error)
      if ('page' in fields) return 'Idempotency-Key' in fields
      if (!isRefused(error)) throw error
    }
    throw networkError()
  }

  /**
   * Uses the key of a highlight or bookmark for an empty note, so that it can make nothing any more.
   * False if it has made something before.
   */
  async #withdraw(key: string): Promise<boolean> {
    try {
      const made = await this.#useUp(this.#postNote(key, emptyNote(key)))
      if (made) await this.#deleteNote(made.item.id)
      return true
    } catch (error) {
      if (!isUsedOtherwise(error)) throw error
      return false
    }
  }

  /** Uses a key for something empty. Any other refusal says nothing about the key, so it has to wait. */
  async #useUp<T>(made: Promise<Made<T> | null>): Promise<Made<T> | null> {
    return made.catch((error: unknown) => {
      throw isRefused(error) && !isUsedOtherwise(error) ? networkError() : error
    })
  }

  /**
   * `onDisk`: what would be left if the page was closed now. If that has not got the key, because the
   * storage is full, it would be sent again as something new. Then it is not sent at all.
   */
  #requireStored(onDisk: { idem?: string } | undefined, idem: string): void {
    if (!onDisk || onDisk.idem === idem) return
    const message = 'Penyimpanan di perangkat ini penuh.'
    throw new ApiError({ status: 0, code: 'network_error', message })
  }

  /** `match`: a note there that looks like this one, and came after it was first sent. */
  async #postPageNote(
    idem: string,
    text: NoteText & { page: number },
    match: Note | undefined,
    beforeSending: () => void,
  ): Promise<Made<Note> | null> {
    if (match && !(await this.#knowsKeys())) return { item: match, isKnown: true }
    beforeSending()
    return this.#postNote(idem, text)
  }

  /**
   * Sends a change. Without a clear answer the server is asked whether it `happened`; if even that
   * is impossible this rejects with `Unsettled`.
   */
  async #settle(
    send: () => Promise<unknown>,
    happened: (data: BookAnnotations) => boolean,
  ): Promise<void> {
    try {
      await send()
    } catch (error) {
      if (!isUnclear(error)) throw error
      this.#recheckLater()
      const data = await this.#fetch().catch(() => {
        throw new Unsettled(error)
      })
      if (!happened(data)) throw error
    }
  }

  /** Deleted already is as good, for instance on another device. */
  async #delete(
    call: () => Promise<{ data?: unknown; error?: unknown; response: Response }>,
    exists: (data: BookAnnotations) => boolean,
  ): Promise<void> {
    await this.#settle(
      () => this.#send(call),
      (data) => !exists(data),
    ).catch((error: unknown) => {
      if (!hasStatus(error, 404)) throw error
    })
  }

  /**
   * The request may even arrive after the server was asked. So it is asked again a little later, and
   * again until it answers; `load` ends this.
   */
  #recheckLater(): void {
    if (this.#recheckTimer) return
    const delay = Math.min(60, 4 * 2 ** this.#rechecks++) * 1000
    this.#recheckTimer = setTimeout(() => {
      this.#recheckTimer = null
      if (!this.#isOpen) return // opening the book loads it anyway
      this.#recheckLater()
      void this.refresh()
    }, delay)
  }

  #lockName(name: string): string {
    return `annotations.${this.#userId}.${this.#bookId}.${name}`
  }

  #enqueue<T>(queue: string, operation: () => Promise<T>): Promise<T> {
    this.#running++
    this.#version++
    setUnsavedWork(this.#lockName('sending'), true)
    const result = (this.#queues.get(queue) ?? Promise.resolve()).then(operation)
    const settled = result.then(
      () => {},
      () => {},
    )
    this.#queues.set(queue, settled)
    void settled.then(() => {
      if (this.#queues.get(queue) === settled) this.#queues.delete(queue)
      this.#version++
      if (--this.#running > 0) return
      setUnsavedWork(this.#lockName('sending'), false)
      this.#confirmed.clear()
      this.#whenIdle.splice(0).forEach((resolve) => resolve())
    })
    return result
  }

  /** Sends new highlights; what fails stays in the outbox. */
  async #createAll(keys: readonly string[], quiet = false): Promise<void> {
    const results = await Promise.allSettled(
      keys.map((key) => this.#enqueue(key, () => this.#create(key))),
    )
    const errors = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason as unknown] : [],
    )
    if (errors.some(isSessionOver)) return
    const refused = errors.find(isRefused)
    // Always said: it will not be sent again, and disappears from the page.
    if (refused) {
      this.#tell({
        tone: 'error',
        text: `Highlight tidak bisa disimpan dan dihapus dari halaman. ${errorMessage(refused)}`,
      })
      return
    }
    if (quiet || errors.length === 0) return
    this.#onNotice({
      tone: 'error',
      text:
        errors.length === 1
          ? 'Highlight belum tersimpan. Periksa koneksi internet Anda.'
          : `${errors.length} highlight belum tersimpan. Periksa koneksi internet Anda.`,
      action: { label: 'Coba lagi', run: () => void this.retryUnsaved() },
    })
  }

  /** Sends one highlight of the outbox and gives its id. `after`: what has to end before. */
  async #create(key: string, after?: Promise<unknown>): Promise<number | null> {
    const before = this.outbox.get(key)
    if (!before) return this.#idOf(key)
    return exclusive(this.#lockName(key), async () => {
      await after
      const entry = this.outbox.get(key)
      if (!entry) {
        // Removed here, or another tab has sent it meanwhile.
        const id = this.#idOf(key)
        if (id !== null) return id
        const twin = await this.#findTwin(before)
        return twin ? this.#accept(key, twin) : null
      }
      if (this.#isDiscarding(entry)) throw networkError()
      const { color, is_public } = entry
      const idem = entry.idem ?? newIdem()
      /** It may be on its way. Not without a key: never sent, or by an older version. */
      const isSent = entry.tried && entry.idem !== undefined
      const sent = withSent(isSent ? entry.sent : [], { color, is_public })
      this.outbox.put(key, {
        ...entry,
        idem,
        sent,
        tried: true,
        sent_public: entry.sent_public === true || is_public,
        failed: false,
      })
      let created: Highlight | null
      try {
        const twin = entry.tried || entry.away ? await this.#findTwin(entry) : undefined
        if (twin && !entry.tried && twin.is_public) {
          // Marked on another device, and made public there: that stays.
          const now = this.outbox.get(key)
          if (now) this.outbox.put(key, { ...now, is_public: true })
        }
        created =
          (await this.#findReplaced(entry)) ??
          (twin && !isSent ? twin : await this.#make(key, { ...entry, idem, sent }, twin))
      } catch (error) {
        const now = this.outbox.get(key)
        if (now && isRefused(error)) this.outbox.remove(key)
        else if (now) this.outbox.put(key, { ...now, failed: !now.away })
        throw error
      }
      if (created) return this.#accept(key, created)
      if (this.outbox.get(key)) {
        this.outbox.remove(key)
        const text = 'Highlight yang belum terkirim sudah dihapus di perangkat lain.'
        this.#tell({ tone: 'info', text })
      }
      return null
    })
  }

  /**
   * Makes a highlight of the outbox, unless an earlier request has. `twin` marks the same words. Null
   * when it was deleted on another device since.
   */
  async #make(
    key: string,
    entry: OutboxEntry & { idem: string },
    twin: Highlight | undefined,
  ): Promise<Highlight | null> {
    const { color, is_public, sent = [] } = entry
    let { idem } = entry
    const isEmpty = (item: Highlight) => item.quote === withdrawn(idem)
    for (;;) {
      this.#requireStored(this.outbox.stored(key), idem)
      let made: Made<Highlight> | null = null
      /** Withdrawn, because there was a twin. That is not the same as deleted by the user. */
      let isWithdrawn = false
      // Ours, if it has arrived. Otherwise it is not needed any more.
      if (!twin || ((await this.#knowsKeys()) && !(await this.#withdraw(idem))))
        made = await this.#postHighlight(idem, entry).catch((error: unknown) => {
          if (!isUsedOtherwise(error)) throw error
          isWithdrawn = true
          return null
        })
      const now = this.outbox.get(key)
      // As an older version withdrew it.
      if (made && isEmpty(made.item)) await this.#deleteHighlight(made.item.id)
      else if (made) {
        // Another device may have changed it since. That stays, unless it was changed here too.
        if (made.isKnown && now)
          this.outbox.put(key, {
            ...now,
            color: sent.every((old) => old.color === now.color) ? made.item.color : now.color,
            is_public: sent.every((old) => old.is_public === now.is_public)
              ? made.item.is_public
              : now.is_public,
          })
        return made.item
      }
      if (twin) {
        // Made public on another device: that stays, too.
        if (now && twin.is_public && !sent.some((old) => old.is_public))
          this.outbox.put(key, { ...now, is_public: true })
        return twin
      }
      // It is only made anew for the note that is waiting for it, or when it never was there.
      if (!now || (!made && !isWithdrawn && !this.drafts.get(key))) return null
      idem = newIdem()
      this.outbox.put(key, { ...now, idem, sent: [{ color, is_public }] })
    }
  }

  /** The server has a highlight of the outbox. */
  #accept(key: string, created: Highlight): number {
    this.#ids.set(key, created.id)
    this.#keys.set(created.id, key)
    if (this.#removed.has(key)) return created.id // deleting it waits in the queue
    const wanted = this.outbox.get(key)
    // Together, so that the highlight is never drawn twice or not at all.
    this.#editHighlights((all) => [...all.filter(({ id }) => id !== created.id), created])
    this.outbox.remove(key)
    const draft = this.drafts.get(key)
    if (draft) this.drafts.put(key, { ...draft, highlight_id: created.id })
    // Changed before the server answered.
    if (wanted?.away) {
      // On the disk, like everything that was done without a connection.
      const { id, color, is_public } = created
      if (wanted.color !== color) this.#keepColor(id, wanted.color)
      if (wanted.is_public !== is_public) this.#keepPublic('h', id, wanted.is_public)
    } else if (wanted) {
      this.setColor(key, wanted.color)
      this.setHighlightPublic(key, wanted.is_public)
    }
    return created.id
  }

  /** Undoing a deletion that did not happen after all only needs the highlight as it was. */
  async #findReplaced({ replaces, color, is_public }: OutboxEntry): Promise<Highlight | undefined> {
    if (replaces === undefined) return undefined
    return this.#patchHighlight(replaces, { color, is_public }).catch((error: unknown) => {
      if (!hasStatus(error, 404)) throw error
      return undefined
    })
  }

  /** The highlight that an earlier attempt made on the server after all. */
  async #findTwin(entry: OutboxEntry): Promise<Highlight | undefined> {
    const data = await this.#fetch()
    const highlights = data.highlights.filter(({ id }) => !this.#removed.has(this.#keyOf(id)))
    return this.#twinIn({ ...data, highlights }, entry)
  }

  /**
   * Not one that is to be deleted: what is made of it would go with it. Of several, the one that
   * looks as it was sent; the others are of other devices.
   */
  #twinIn({ highlights }: BookAnnotations, entry: OutboxEntry): Highlight | undefined {
    const twins = highlights.filter(
      (other) =>
        !this.changes.get(`delete.h${other.id}`) &&
        isSameText({ ...other, rects: asRects(other.rects) }, entry),
    )
    const { sent = [entry] } = entry
    const isAsSent = ({ note, color }: Highlight) =>
      !note && sent.some((old) => old.color === color)
    return twins.find(isAsSent) ?? twins[0]
  }

  #patchHighlight(highlightId: number, body: { color?: HighlightColor; is_public?: boolean }) {
    return this.#send(() =>
      api.PATCH('/api/highlights/{highlightId}', { params: { path: { highlightId } }, body }),
    )
  }

  #patchNote(noteId: number, body: { body?: string; is_public?: boolean }) {
    return this.#send(() =>
      api.PATCH('/api/notes/{noteId}', { params: { path: { noteId } }, body }),
    )
  }

  #deleteNote(noteId: number): Promise<void> {
    return this.#delete(
      deleteNote(noteId),
      ({ highlights, page_notes }) =>
        page_notes.some(({ id }) => id === noteId) ||
        highlights.some(({ note }) => note?.id === noteId),
    )
  }

  /** Remembers what is about to be sent, on the disk: the answer may be lost together with the tab. */
  #rememberAttempt(
    draft: NoteDraft,
    attempt: Attempt & { idem: string },
    more: Partial<NoteDraft> = {},
  ): void {
    const { target } = draft
    const name = draftName(target)
    this.drafts.put(name, { ...(this.drafts.get(name) ?? draft), ...more, target, attempt })
    const onDisk = this.drafts.stored(name)
    this.#requireStored(onDisk && { idem: onDisk.attempt?.idem }, attempt.idem)
  }

  #forgetAttempt(name: string, change: Partial<NoteDraft> = {}): void {
    const draft = this.drafts.get(name)
    if (draft) this.drafts.put(name, { ...draft, attempt: undefined, ...change })
  }

  /**
   * The same for a change of a note that is there. Returns how to forget it. `#merge` has done it for
   * what was waiting.
   */
  #rememberEdit(
    name: string,
    { body, is_public }: NoteText,
    text: NoteText,
    more: Partial<NoteDraft>,
  ): () => void {
    const draft = this.drafts.get(name)
    if (!draft || draft.auto) return () => {}
    const { base, sent } = draft
    // Not what it was before an earlier attempt: this is what is shown, perhaps from another device.
    const was = { body, is_public }
    const others = sent?.filter((old) => !isSameNote(old, text)) ?? []
    this.#keep({ ...draft, ...more, base: was, sent: [...others, text] })
    return () => {
      const now = this.drafts.get(name)
      if (now && !now.auto) this.#keep({ ...now, base, sent })
    }
  }

  async #saveHighlightNote(key: string, body: string, beforeSending: () => void): Promise<void> {
    const isNew = this.outbox.get(key) !== undefined
    const known = this.drafts.get(key)?.highlight_id
    const highlightId = (await this.#create(key)) ?? known
    if (highlightId === undefined) throw notFound()
    this.#rememberKey(key, highlightId)
    const target = { kind: 'highlight', key } as const
    const cached = this.#data()?.highlights.find(({ id }) => id === highlightId)
    const before = this.drafts.get(key)?.attempt
    try {
      if (cached?.note) {
        const { body: stored } = cached.note
        // Marked and noted on another device as well, which the user has not seen.
        if (isNew && !isSameBody(stored, body) && !(before && wasSent(before, stored)))
          throw duplicate('Highlight ini sudah diberi catatan di perangkat lain.')
        beforeSending()
        const forget = this.#rememberEdit(
          key,
          cached.note,
          { body, is_public: false },
          { highlight_id: highlightId },
        )
        const note = await this.#patchNote(cached.note.id, { body }).catch((error: unknown) => {
          if (!isUnclear(error)) forget()
          if (!hasStatus(error, 404)) throw error
          return null // the note was deleted on another device; the text is still wanted
        })
        if (note) {
          this.#forgetAttempt(key)
          if (before?.idem) {
            // Perhaps not the one that was sent, which must not arrive once this is deleted.
            const { attempt, ...draft } = { target, page: 1, body, is_public: false, attempt: before }
            const slots = discardNote(key, { ...draft, attempt })
            for (const [slot, change] of Object.entries(slots))
              this.changes.put(slot, { ...change, keep: note.id } as Change)
            if (!this.#isAway) void this.retryUnsaved(true)
          }
          return this.#setHighlightNote(key, note)
        }
      }
      const page = cached?.page ?? this.drafts.get(key)?.page ?? 1
      const text = { body, is_public: false }
      let idem = before?.idem ?? newIdem()
      let sent = withSent(before?.idem ? before.sent : [], text)
      let note: Note | undefined
      while (!note) {
        beforeSending()
        this.#rememberAttempt(
          { target, page, ...text },
          { body, known: [], idem, sent },
          { highlight_id: highlightId },
        )
        const made = await this.#postNote(idem, { highlight_id: highlightId, body })
        if (made?.item.highlight_id === highlightId) note = made.item
        else {
          // Deleted since on another device, but the text is still wanted.
          idem = newIdem()
          sent = [text]
        }
      }
      if (!isSameBody(note.body, body) && isChanged(sent, body)) {
        // Changed since on another device, and here too: as if that device had made it.
        if (!sent.some((old) => isSameBody(old.body, note!.body)))
          throw duplicate('Highlight ini sudah diberi catatan di perangkat lain.')
        beforeSending()
        note = await this.#patchNote(note.id, { body })
      }
      this.#forgetAttempt(key)
      this.#setHighlightNote(key, note)
    } catch (error) {
      // An earlier request may still be on its way.
      if (!isUnclear(error)) this.#forgetAttempt(key, { attempt: before })
      if (hasStatus(error, 404)) this.#dropHighlight(key)
      if (!hasStatus(error, 409)) throw error
      const other = (await this.#fetch()).highlights.find(({ id }) => id === highlightId)?.note
      if (other) this.#setHighlightNote(key, other)
      // An earlier attempt of our own whose answer was lost.
      const isOurs = other && (isSameBody(other.body, body) || (before && wasSent(before, other.body)))
      if (!isOurs) throw error
      if (!isSameBody(other.body, body)) {
        beforeSending()
        this.#setHighlightNote(key, await this.#patchNote(other.id, { body }))
      }
      this.#forgetAttempt(key)
    }
  }

  async #savePageNote(
    target: Exclude<NoteTarget, { kind: 'highlight' }>,
    body: string,
    is_public: boolean,
    beforeSending: () => void,
  ): Promise<void> {
    const name = draftName(target)
    const draft = this.drafts.get(name)
    // The key of a note belongs to its highlight, even if the text is now for the page.
    const attempt = draft?.target.kind === 'highlight' ? undefined : draft?.attempt
    const key = attempt?.idem
    let idem = key ?? newIdem()
    const cached = (id: number) => this.#data()?.page_notes.find((note) => note.id === id)
    let id = target.kind === 'note' ? target.id : (draft?.note_id ?? this.#noteIds.get(name))
    const page =
      target.kind === 'page' ? target.page : (cached(target.id)?.page ?? draft?.page ?? null)
    if (page === null) throw notFound()
    if (id === undefined && attempt && !key) {
      id = findArrived(await this.#fetch(), page, attempt)?.id
      this.#forgetAttempt(name, { note_id: id })
    }
    const store = (note: Note) => {
      this.#editPageNotes((all) => [
        // With a key, `id` was only a guess.
        ...all.filter((other) => other.id !== note.id && (key || other.id !== id)),
        note,
      ])
      this.#setDoubt(`n${note.id}`, false)
      this.#claim(note.id, name)
      // Thrown away since, and still to be deleted: what is typed from now on is another note.
      if (target.kind !== 'page' || this.changes.get(`discard-note${idem}.${name}`)) return
      // What is typed from now on changes this note.
      this.#noteIds.set(name, note.id)
      this.#forgetAttempt(name, { note_id: note.id })
    }
    /** Undefined when there is no such note: deleted on another device, but the text is still wanted. */
    const change = async (noteId: number, text: NoteText = { body, is_public }) => {
      let note: Note | undefined
      beforeSending()
      const was = cached(noteId)
      // With a key, that tells what is to be taken back.
      const forget = was && !key && noteId === id && this.#rememberEdit(name, was, text, { note_id: id })
      try {
        await this.#settle(
          async () => void (note = await this.#patchNote(noteId, text)),
          ({ page_notes }) => {
            note = page_notes.find((other) => other.id === noteId)
            return note?.is_public === text.is_public && isSameBody(note.body, text.body)
          },
        )
      } catch (error) {
        const old = cached(noteId)
        if (!isUnclear(error) && forget) forget()
        if (error instanceof Unsettled && old && old.is_public !== text.is_public)
          this.#setDoubt(`n${noteId}`, true)
        if (!hasStatus(error, 404)) throw error
      }
      return note
    }
    if (id !== undefined && !key) {
      let note = await change(id)
      if (!note && attempt) {
        // It was written anew before, but the answer got lost.
        const arrived = findArrived(await this.#fetch(), page, attempt)
        if (arrived) note = await change(arrived.id)
      }
      if (note) return store(note)
    }
    let match = key ? findArrived(await this.#fetch(), page, attempt!) : undefined
    const known = key ? attempt!.known : (this.#data()?.page_notes.map((note) => note.id) ?? [])
    const text = { body, is_public }
    let sent = withSent(key ? attempt!.sent : [], text)
    try {
      for (;;) {
        beforeSending()
        this.#rememberAttempt({ target, page, ...text }, { body, known, idem, sent })
        const made = await this.#postPageNote(idem, { page, ...text }, match, beforeSending)
        if (made) {
          const wanted = made.isKnown ? newest(made.item, text, sent) : made.item
          const isDone =
            isSameBody(wanted.body, made.item.body) && wanted.is_public === made.item.is_public
          const note = isDone ? made.item : await change(made.item.id, wanted)
          if (note) return store(note)
        }
        // Deleted since on another device, but the text is still wanted.
        idem = newIdem()
        sent = [text]
        match = undefined
      }
    } catch (error) {
      if (isUnclear(error)) this.#recheckLater()
      // An earlier request may still be on its way.
      else this.#forgetAttempt(name, { attempt })
      throw error
    }
  }

  /** This note is that of the draft `name`: other drafts with the same text are another one. */
  #claim(id: number, name: string): void {
    for (const [other, draft] of Object.entries(this.drafts.snapshot())) {
      const { attempt } = draft
      if (other === name || !attempt || attempt.known.includes(id)) continue
      this.drafts.put(other, { ...draft, attempt: { ...attempt, known: [...attempt.known, id] } })
    }
  }

  /** Notes that did arrive without us knowing: their drafts are done, or change them from now on. */
  #recogniseNotes(data: BookAnnotations): void {
    for (const [name, draft] of Object.entries(this.drafts.all())) {
      const { target, attempt, body, is_public } = draft
      if (!attempt || this.#isRemoving(target, attempt.body)) continue
      if (target.kind === 'highlight') {
        const id = this.#idOf(target.key) ?? draft.highlight_id
        const note = data.highlights.find((highlight) => highlight.id === id)?.note
        // It would go with its highlight, which the user has deleted without seeing it there.
        if (this.changes.get(`delete.h${id}`)) continue
        if (note && isSameBody(note.body, body)) this.#finishDraft(name)
        continue
      }
      const others = Object.entries(this.drafts.snapshot()).flatMap(([other, value]) =>
        other === name || value.target.kind === 'highlight' ? [] : [value],
      )
      const taken = others.flatMap(({ note_id }) => note_id ?? [])
      const known = [...attempt.known, ...taken]
      const note = findArrived(data, draft.page, { ...attempt, known })
      if (!note) continue
      const isSame = isSameBody(note.body, body) && note.is_public === is_public
      if (attempt.idem && (draft.auto || !isSame)) {
        // Taken for this one, but it may be of another device. Sending it with its key tells.
        if (draft.note_id !== note.id) this.drafts.put(name, { ...draft, note_id: note.id })
        continue
      }
      // It may as well be that of another draft.
      const isTwin = ({ page, attempt: other }: NoteDraft) =>
        page === draft.page && other !== undefined && wasSent(other, note.body)
      if (attempt.idem && others.some(isTwin)) continue
      this.#claim(note.id, name)
      this.#noteIds.set(name, note.id)
      if (isSame) this.#finishDraft(name)
      else this.#forgetAttempt(name, { note_id: note.id })
    }
  }

  // ---- Changing one value ---------------------------------------------------------------------

  #changeHighlight(
    key: string,
    change: { color: HighlightColor } | { is_public: boolean },
    failed: string,
  ): void {
    const waiting = this.outbox.get(key)
    if (waiting) return this.outbox.put(key, { ...waiting, ...change }) // sent along by #create
    const id = this.#idOf(key)
    if (id !== null && this.#isKept(`h${id}`)) {
      if ('color' in change) this.#keepColor(id, change.color)
      else this.#keepPublic('h', id, change.is_public)
      return
    }
    const [field, value] = Object.entries(change)[0] as ['color' | 'is_public', unknown]
    this.#change({
      name: `${key}.${field}`,
      queue: key,
      read: () => this.#data()?.highlights.find(({ id }) => this.#keyOf(id) === key)?.[field],
      write: (next) =>
        this.#editHighlights((all) =>
          all.map((item) => (this.#keyOf(item.id) === key ? { ...item, [field]: next } : item)),
        ),
      value,
      send: async () => {
        const id = this.#idOf(key)
        if (id !== null) await this.#patchHighlight(id, change)
      },
      stored: ({ highlights }) => highlights.find(({ id }) => id === this.#idOf(key))?.[field],
      visibilityOf: field === 'is_public' ? key : undefined,
      gone: () => this.#dropHighlight(key),
      goneText: 'Highlight ini sudah dihapus di perangkat lain.',
      failed,
    })
  }

  /**
   * Shows a value at once; goes back to the last one the server has when it cannot be saved. For
   * visibility, "private" is only claimed once the server has said so.
   */
  #change<T>(options: {
    name: string
    queue: string
    read: () => T | undefined
    write: (value: T) => void
    value: T
    send: () => Promise<unknown>
    /** The value in an answer of the server. */
    stored: (data: BookAnnotations) => T | undefined
    /** Key of the item whose visibility this is. */
    visibilityOf?: string
    gone: () => void
    goneText: string
    failed: string
  }): void {
    const { name, read, write, value, visibilityOf } = options
    const old = read()
    const inDoubt = visibilityOf !== undefined && this.doubts.snapshot().has(visibilityOf)
    if (old === undefined || (old === value && !inDoubt)) return
    const setDoubt = (doubt: boolean) => {
      if (visibilityOf !== undefined) this.#setDoubt(visibilityOf, doubt)
    }
    if (!this.#confirmed.has(name)) this.#confirmed.set(name, old)
    write(value)
    setDoubt(value === false)
    this.#enqueue(options.queue, async () => {
      await this.#settle(options.send, (data) => options.stored(data) === value)
    }).then(
      () => {
        this.#confirmed.set(name, value)
        if (read() === value) setDoubt(false)
      },
      (error: unknown) => {
        if (hasStatus(error, 404)) {
          setDoubt(false)
          options.gone()
          this.#onNotice({ tone: 'info', text: options.goneText })
          return
        }
        const isUnsettled = error instanceof Unsettled && visibilityOf !== undefined
        // Then assume that others can see it.
        if (isUnsettled) this.#confirmed.set(name, true)
        if (read() !== value) return // changed again meanwhile
        write((this.#confirmed.has(name) ? this.#confirmed.get(name) : old) as T)
        setDoubt(isUnsettled)
        this.#noticeFailure(
          isUnsettled ? 'Belum pasti siapa yang bisa melihatnya.' : options.failed,
          error,
          () => this.#change(options),
        )
      },
    )
  }

  #setDoubt(key: string, doubt: boolean): void {
    const all = this.doubts.snapshot()
    if (all.has(key) === doubt) return
    this.doubts.set(new Set(doubt ? [...all, key] : [...all].filter((other) => other !== key)))
  }

  // ---- Undo and messages ----------------------------------------------------------------------

  #noticeRemoval(
    text: string,
    options: {
      removal: Promise<unknown>
      failed: string
      putBack: () => void
      again: () => void
      /**
       * Undoes it: at once puts everything where it survives closing the tab, and returns how to
       * send it, given when the removal has ended.
       */
      restore: () => (settled: Promise<void>) => Promise<void>
      restored?: string
    },
  ): void {
    let undone = false
    const settled = options.removal.then(
      () => {},
      (error: unknown) => {
        if (undone) return // what is being restored finds out whether it is still there
        options.putBack()
        this.#noticeFailure(
          error instanceof Unsettled ? 'Belum pasti sudah terhapus.' : options.failed,
          error,
          options.again,
        )
      },
    )
    // The server forgets at once, which matters for what was public; undoing makes a new one.
    const undo = () => {
      undone = true
      const send = options.restore()
      const { restored } = options
      if (restored) this.#onNotice({ tone: 'info', text: 'Mengembalikan…' })
      send(settled).then(
        () => restored && this.#onNotice({ tone: 'info', text: restored }),
        (error: unknown) =>
          this.#noticeFailure('Belum dikembalikan di server.', error, () => {
            void this.retryUnsaved()
          }),
      )
    }
    this.#onNotice({ tone: 'info', text, action: { label: 'Urungkan', run: undo } })
  }

  #noticeFailure(text: string, error: unknown, again: () => void): void {
    if (isSessionOver(error)) return
    this.#onNotice({
      tone: 'error',
      text: `${text} ${errorMessage(error)}`,
      action: isRefused(error) ? undefined : { label: 'Coba lagi', run: again },
    })
  }

  /** For a bookmark that still waits. It is also sent again by itself: above a sheet there is no button. */
  #noticeUnsent(error: unknown): void {
    if (isSessionOver(error)) return
    const text = 'Belum terkirim.'
    if (this.#isOpen && this.#isCovered())
      toast.error(`${text} ${errorMessage(error)}`, this.#lockName('unsent'))
    else this.#noticeFailure(text, error, () => void this.retryUnsaved())
  }

  /** Saves a note whose deletion is being undone, from its draft. */
  async #saveRestored(name: string, settled?: Promise<void>): Promise<void> {
    if (this.#restoring.has(name)) return
    this.#restoring.add(name)
    try {
      await settled
      // Gone or no longer `auto`: another tab has saved it, or the user has opened it.
      const waiting = () => {
        const draft = this.drafts.get(name)
        return draft?.auto ? draft : undefined
      }
      const target = waiting()?.target
      if (target) await this.#saveDraft(target, waiting)
    } catch (error) {
      if (error instanceof Dropped) return
      const draft = this.drafts.get(name)
      // Trying again would not help; it stays among the drafts.
      if (draft && isRefused(error))
        this.drafts.put(name, { ...(typedText(draft) ?? draft), auto: undefined, edit: undefined })
      throw error
    } finally {
      this.#restoring.delete(name)
    }
  }

  async #finishRestoring(name: string, quiet: boolean): Promise<void> {
    await this.#saveRestored(name).catch((error: unknown) => {
      if (quiet && !isRefused(error)) return
      const text = this.drafts.isPersistent
        ? 'Catatan belum tersimpan, teksnya ada di draf.'
        : 'Catatan belum tersimpan.'
      if (this.#isOpen) this.#noticeFailure(text, error, () => void this.retryUnsaved())
      else if (!isSessionOver(error)) toast.error(`${text} ${errorMessage(error)}`)
    })
  }

  // ---- The cache ------------------------------------------------------------------------------

  #keyOf(id: number): string {
    return this.#keys.get(id) ?? `h${id}`
  }

  #idOf(key: string): number | null {
    return this.#ids.get(key) ?? (/^h\d+$/.test(key) ? Number(key.slice(1)) : null)
  }

  #data(): BookAnnotations | undefined {
    return this.#client.getQueryData<BookAnnotations>(this.queryKey)
  }

  #current(): Annotations {
    const empty = { book_id: this.#bookId, bookmarks: [], highlights: [], page_notes: [] }
    return this.view(this.#data() ?? empty, this.outbox.snapshot())
  }

  #edit(change: (data: BookAnnotations) => Partial<BookAnnotations>): void {
    this.#client.setQueryData<BookAnnotations>(
      this.queryKey,
      (data) => data && { ...data, ...change(data) },
    )
  }
  #editHighlights(change: (all: Highlight[]) => Highlight[]): void {
    this.#edit(({ highlights }) => ({ highlights: change(highlights) }))
  }
  #editPageNotes(change: (all: Note[]) => Note[]): void {
    this.#edit(({ page_notes }) => ({
      page_notes: change(page_notes).sort((a, b) => a.page - b.page || a.id - b.id),
    }))
  }
  #editBookmarks(change: (all: Bookmark[]) => Bookmark[]): void {
    this.#edit(({ bookmarks }) => ({ bookmarks: change(bookmarks) }))
  }
  #setHighlightNote(key: string, note: Note | null): void {
    this.#editHighlights((all) =>
      all.map((item) => (this.#keyOf(item.id) === key ? { ...item, note } : item)),
    )
  }
  #dropNote(id: number): void {
    this.#editPageNotes((all) => all.filter((other) => other.id !== id))
    this.#editHighlights((all) =>
      all.map((other) => (other.note?.id === id ? { ...other, note: null } : other)),
    )
  }
  #dropHighlight(key: string): void {
    this.#editHighlights((all) => all.filter(({ id }) => this.#keyOf(id) !== key))
  }
}

const deleteHighlight = (highlightId: number) => () =>
  api.DELETE('/api/highlights/{highlightId}', { params: { path: { highlightId } } })
const deleteNote = (noteId: number) => () =>
  api.DELETE('/api/notes/{noteId}', { params: { path: { noteId } } })

/** The page note that a request without an answer made after all. */
const findArrived = (
  { page_notes }: BookAnnotations,
  page: number,
  attempt: Attempt,
) =>
  page_notes.find(
    (note) =>
      note.page === page && wasSent(attempt, note.body) && !attempt.known.includes(note.id),
  )

/** This text is one that was sent, and nobody has changed it since. */
const wasSent = ({ body, sent = [] }: Attempt, stored: string): boolean =>
  isSameBody(stored, body) || sent.some((old) => isSameBody(stored, old.body))

/** The text was changed here after it had been sent. */
const isChanged = (sent: readonly NoteText[], body: string): boolean =>
  sent.some((old) => !isSameBody(old.body, body))

/**
 * What a note is to become that an earlier request made. Another device may have changed it since:
 * that stays, and only what was changed here too is added.
 */
function newest(stored: NoteText, wanted: NoteText, sent: readonly NoteText[]): NoteText {
  const { body } = stored
  const isOurs = isUndone(stored, wanted, sent) && !isChangedElsewhere(stored, undefined, sent)
  const is_public = isOurs ? wanted.is_public : stored.is_public
  if (!isChanged(sent, wanted.body)) return { body, is_public }
  if (sent.some((old) => isSameBody(old.body, body))) return { body: wanted.body, is_public }
  // Joined before, when the answer got lost.
  const isJoined = body.trim().endsWith(`\n\n${wanted.body.trim()}`)
  return { body: isJoined ? body : joined(body, wanted.body), is_public }
}

/** Both texts of a note that was changed on two devices. */
function joined(stored: string, ours: string): string {
  const body = `${stored}\n\n${ours}`
  if ([...body].length <= MAX_NOTE_LENGTH) return body
  throw duplicate(
    'Catatan ini juga diubah di perangkat lain, dan gabungannya terlalu panjang.',
  )
}

const duplicate = (message: string) => new ApiError({ status: 409, code: 'duplicate', message })

/** What a draft that was deleted may have left on the server. */
const discardNote = (name: string, draft: NoteDraft): Record<string, Change> =>
  // The key is in the name, because a text that was written after it can be deleted as well.
  draft.attempt
    ? { [`discard-note${draft.attempt.idem ?? ''}.${name}`]: { kind: 'discard-note', draft } }
    : {}

/** The key that a change is about. */
const keyOf = (change: Change | undefined): string | undefined => {
  if (change?.kind === 'discard') return change.entry.idem
  if (change?.kind === 'discard-note') return change.draft.attempt?.idem
  return change?.kind === 'bookmark' ? change.idem : undefined
}

/**
 * What a key is used for when the annotation it was made for is not wanted any more. On page 1,
 * which every book has. Others never see it: it is private, and not at the highlight of a note.
 */
const withdrawn = (idem: string): string => `Dihapus sebelum terkirim (${idem})`
const WITHDRAWN = /^Dihapus sebelum terkirim \([0-9a-f]{32}\)$/
const emptyNote = (idem: string) => ({ page: 1, body: withdrawn(idem), is_public: false })
const emptyHighlight = (idem: string): OutboxEntry => ({
  page: 1,
  color: 'yellow',
  quote: withdrawn(idem),
  rects: [[0, 0, 0.01, 0.01]],
  is_public: false,
  tried: true,
  failed: false,
})

/**
 * Exactly what was made of a key, and nothing that the user wrote: it is not shown, and deleted when
 * it is found. All of these are of this user, because the server gives nobody else's.
 */
const isWithdrawnNote = ({ page, body, is_public, highlight_id }: Note): boolean =>
  WITHDRAWN.test(body) && page === 1 && !is_public && highlight_id === null
const isWithdrawnHighlight = ({ page, color, quote, rects, is_public, note }: Highlight): boolean =>
  WITHDRAWN.test(quote) &&
  page === 1 &&
  !is_public &&
  note === null &&
  color === 'yellow' &&
  JSON.stringify(rects) === JSON.stringify(emptyHighlight('').rects)

const invalidFields = (error: unknown): object => {
  if (!hasStatus(error, 422)) return {}
  const { code, details } = error as ApiError
  const fields = details?.fields
  return code === 'validation_failed' && typeof fields === 'object' && fields ? fields : {}
}
/** The key belongs to another kind of annotation. */
const isUsedOtherwise = (error: unknown): boolean => 'Idempotency-Key' in invalidFields(error)

/** Each attempt sends it again, and it may take many. */
const withValue = <T>(sent: T[] = [], value: T): T[] =>
  sent.includes(value) ? sent : [...sent, value]

const withSent = <T extends object>(sent: T[] = [], value: T): T[] =>
  sent.some((old) => JSON.stringify(old) === JSON.stringify(value)) ? sent : [...sent, value]

/** Not a value that another device has given it since ours may have arrived. */
const mayReplace = <T>(stored: T, { was, value, sent }: { was: T; value: T; sent?: T[] }) =>
  !sent || [was, value, ...sent].includes(stored)

/**
 * Another device has given a bookmark this label, and this one has neither shown nor sent it. The rule
 * for everything that was done here meanwhile, whether it is still the same bookmark or a new one:
 *
 * - **Such a label stays**: it is not replaced, not cleared, and its bookmark is not deleted.
 * - The user is told, with both labels, when that refuses what they asked for (`labelStays`).
 * - Any other label gives way to what was done here: the user has seen it, or there is none to lose.
 *
 * Unlike two versions of a note, two labels are not joined: a label is a short name.
 */
const isTheirLabel = (
  label: string,
  { was, sent = [] }: Pick<Extract<Change, { kind: 'bookmark' }>, 'was' | 'sent'>,
): boolean => label !== '' && label !== was.label && !sent.includes(label)

const labelStays = ({ page, label }: Bookmark, wanted: BookmarkState): string => {
  const refused = wanted.label
    ? `Label “${wanted.label}” tidak dipakai.`
    : wanted.present
      ? 'Label itu tidak dihapus.'
      : 'Bookmark itu tidak dihapus.'
  return `Bookmark halaman ${page} sudah berlabel “${label}” dari perangkat lain. ${refused}`
}

/** So that it takes its turn among the other operations of the same item. */
const queueOf = (slot: string, change: Change, keyOf: (id: number) => string): string => {
  if (change.kind === 'color' || (change.kind !== 'bookmark' && 'of' in change && change.of === 'h'))
    return keyOf(change.id)
  return slot.slice(slot.indexOf('.') + 1)
}

export const KEPT = 'Tersimpan di perangkat ini. Dikirim saat Anda online lagi.'

const visibilityFailed = (what: string, isPublic: boolean) =>
  isPublic ? `${what} masih privat.` : `${what} masih publik.`

const notFound = () =>
  new ApiError({ status: 404, code: 'not_found', message: 'Data tidak ditemukan.' })

/** Not `crypto.randomUUID`, which is missing without HTTPS. */
const newKey = () => `x${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`

/** An idempotency key. The server never forgets one, so it must never come up again. */
const newIdem = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
