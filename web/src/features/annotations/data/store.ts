import type { QueryClient } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import { ApiError, errorMessage } from '@/api/errors'
import { currentUserQuery } from '@/features/auth/current-user'
import { setUnsavedWork } from '@/lib/unsaved-work'
import type { HighlightColor, HighlightDraft, Rect } from '../engine'
import { exclusive } from './exclusive'
import { LocalRecord } from './localRecord'
import { Observed } from './observed'
import type {
  Annotations,
  BookAnnotations,
  Bookmark,
  Highlight,
  HighlightItem,
  Note,
  NoteDraft,
  NoteTarget,
  Notice,
  OutboxEntry,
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
  error instanceof ApiError && error.status === status
/** The login page or the reload for the other account already tells the user. */
const isSessionOver = (error: unknown) => hasStatus(error, 401)
/** The server will answer the same next time. */
const isRefused = (error: unknown) =>
  error instanceof ApiError &&
  error.status >= 400 &&
  error.status < 500 &&
  ![401, 403, 408, 429].includes(error.status)
/** No answer that says what the server did. Any other failure means that nothing has changed. */
const isUnclear = (error: unknown) =>
  !(error instanceof ApiError) ||
  error.status === 0 ||
  error.status === 408 ||
  error.status >= 500

/** An unclear answer, and the server could not be asked either. */
class Unsettled extends ApiError {
  constructor(cause: unknown) {
    super({ status: 0, code: 'network_error', message: errorMessage(cause) })
  }
}

/** The server trims the text and unifies its line ends. */
const isSameBody = (a: string, b: string) =>
  a.replace(/\r\n?/g, '\n').trim() === b.replace(/\r\n?/g, '\n').trim()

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
 * - In this tab a queue for each item, and among tabs a lock, keep an entry from being sent twice.
 */
export class AnnotationStore {
  readonly queryKey: readonly unknown[]
  readonly outbox: LocalRecord<OutboxEntry>
  readonly drafts: LocalRecord<NoteDraft>
  /** Keys of what may be public although the user made it private. */
  readonly doubts = new Observed<ReadonlySet<string>>(new Set())
  #onNotice: (notice: Notice) => void = () => {}
  /** A reader shows this book. */
  #isOpen = false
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
    )
  }

  /** Where messages go: to the reader that is open. */
  listen(onNotice: (notice: Notice) => void): () => void {
    this.#onNotice = onNotice
    this.#isOpen = true
    return () => {
      if (this.#onNotice !== onNotice) return
      this.#onNotice = () => {}
      this.#isOpen = false
    }
  }

  // ---- Reading --------------------------------------------------------------------------------

  /** For the query: waits for changes on their way, which the answer might not contain yet. */
  async load(signal?: AbortSignal): Promise<BookAnnotations> {
    for (;;) {
      if (this.#running > 0) await new Promise<void>((resolve) => this.#whenIdle.push(resolve))
      const version = this.#version
      const data = await this.#fetch(signal)
      if (version !== this.#version) continue
      this.#rechecks = 0
      if (this.#recheckTimer) clearTimeout(this.#recheckTimer)
      this.#recheckTimer = null
      this.doubts.set(new Set())
      this.#recogniseNotes(data)
      return data
    }
  }

  /** Asks the server now if an answer was unclear, e.g. because the connection is back. */
  recheck(): void {
    if (this.#recheckTimer) void this.refresh()
  }

  refresh(): Promise<void> {
    return this.#client.invalidateQueries({ queryKey: this.queryKey })
  }

  view(
    data: BookAnnotations,
    outbox: Readonly<Record<string, OutboxEntry>>,
    doubts: ReadonlySet<string> = this.doubts.snapshot(),
  ): Annotations {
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
        note: null,
        unsaved: entry.failed,
        restoring: entry.replaces !== undefined && !entry.failed,
      }
    })
    const replaced = new Set(entries.map(([, entry]) => entry.replaces))
    const saved = data.highlights
      .filter(({ id }) => !replaced.has(id))
      .map((highlight): HighlightItem => {
        const key = this.#keyOf(highlight.id)
        const unsure = doubts.has(key)
        return {
          key,
          page: highlight.page,
          color: highlight.color,
          quote: highlight.quote,
          rects: asRects(highlight.rects),
          is_public: highlight.is_public || unsure,
          unsure,
          note: highlight.note,
          unsaved: false,
          restoring: false,
        }
      })
    return {
      highlights: [...saved, ...waiting].sort(byPosition),
      pageNotes: data.page_notes.map(({ id, page, body, is_public }) => {
        const unsure = doubts.has(`n${id}`)
        return { key: `n${id}`, id, page, body, is_public: is_public || unsure, unsure }
      }),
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
      this.outbox.put(key, { ...draft, color, is_public: false, tried: false, failed: false })
      return key
    })
    void this.#createAll(added)
    return keys
  }

  /** Sends what is still only on this device. `quiet`: not asked for by the user. */
  async retryUnsaved(quiet = false): Promise<void> {
    const idle = Object.keys(this.outbox.snapshot()).filter((key) => !this.#queues.has(key))
    await this.#createAll(idle, quiet)
    for (const [name, draft] of Object.entries(this.drafts.snapshot())) {
      if (!draft.auto || this.outbox.get(name)) continue // the latter failed just now
      await this.#finishRestoring(name, quiet)
    }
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
    this.#removed.add(key)
    this.outbox.remove(key)
    this.#editHighlights((all) => all.filter((highlight) => highlight !== cached))
    let id = cached?.id
    const removal = this.#enqueue(key, async () => {
      id ??=
        this.#ids.get(key) ??
        // Offline this cannot be known; if it exists it comes back with the next loading.
        (entry?.tried
          ? await this.#findTwin(entry).then(
              (twin) => twin?.id,
              () => undefined,
            )
          : undefined) ??
        entry?.replaces
      if (id === undefined) return // never reached the server
      const highlightId = id
      await this.#delete(
        () => api.DELETE('/api/highlights/{highlightId}', { params: { path: { highlightId } } }),
        ({ highlights }) => highlights.some((other) => other.id === highlightId),
      )
    })
    const { page, color, quote, rects } = item
    this.#noticeRemoval(item.note ? 'Highlight dan catatannya dihapus.' : 'Highlight dihapus.', {
      removal,
      failed: 'Highlight gagal dihapus.',
      putBack: () => {
        this.#removed.delete(key)
        if (cached)
          this.#editHighlights((all) => [...all.filter((other) => other.id !== cached.id), cached])
        else if (entry) this.outbox.put(key, { ...entry, failed: true })
      },
      again: () => this.removeHighlight(key),
      restore: () => {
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
        return async (settled) => {
          await this.#enqueue(again, () => this.#create(again, settled))
          if (item.note) await this.#saveRestored(again)
        }
      },
      restored: item.note ? 'Highlight dan catatannya kembali.' : 'Highlight kembali.',
    })
  }

  // ---- Notes ----------------------------------------------------------------------------------

  draftOf(target: NoteTarget): NoteDraft | undefined {
    return this.drafts.get(draftName(target))
  }

  /** What the user is typing. False when it is only in memory. */
  putDraft(draft: NoteDraft): boolean {
    const { note_id, highlight_id, attempt } = this.draftOf(draft.target) ?? {}
    // From now on the user decides when it is saved, so `auto` ends here.
    this.#keep({ ...draft, note_id, highlight_id, attempt, auto: undefined })
    return this.drafts.isPersistent
  }

  dropDraft(target: NoteTarget): void {
    this.drafts.remove(draftName(target))
  }

  /** For a note about a page: goes on with one that was started here, or begins another. */
  newPageNote(page: number): NoteTarget {
    for (const [name, { target }] of Object.entries(this.drafts.snapshot()))
      if (target.kind === 'page' && target.page === page && this.#ownDrafts.has(name)) return target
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
    this.drafts.put(draftName(target), { ...draft, target: orphan })
    return orphan
  }

  /**
   * Saves a note, and drops its draft unless that has changed meanwhile. Rejects when saving fails:
   * the text must stay where the user is typing it. 409 `duplicate`: another device gave this
   * highlight a note, now loaded. 404: the highlight is gone.
   */
  saveNote(target: NoteTarget, body: string, isPublic: boolean): Promise<void> {
    return this.#saveDraft(target, () => ({ body, is_public: isPublic }))
  }

  /** `read` gives what to save once it is the turn of this tab; nothing if that is not needed. */
  async #saveDraft(
    target: NoteTarget,
    read: () => Pick<NoteDraft, 'body' | 'is_public'> | undefined,
  ): Promise<void> {
    const name = draftName(target)
    const queue = target.kind === 'highlight' ? target.key : name
    await this.#enqueue(queue, () =>
      exclusive(this.#lockName(`note.${name}`), async () => {
        const wanted = read()
        if (!wanted) return
        const { body, is_public } = wanted
        if (target.kind === 'highlight') await this.#saveHighlightNote(target.key, body)
        else await this.#savePageNote(target, body, is_public)
        // Before the next tab has its turn: without the draft it has nothing to do.
        const now = this.drafts.get(name)
        if (now?.body === body && now.is_public === is_public) this.drafts.remove(name)
      }),
    )
  }

  #keep(draft: NoteDraft): void {
    this.drafts.put(draftName(draft.target), draft)
  }

  setPageNotePublic(id: number, isPublic: boolean): void {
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
    const { page, body } = note
    const is_public = note.is_public && !this.doubts.snapshot().has(`n${id}`)
    this.#editPageNotes((all) => all.filter((other) => other.id !== id))
    this.#noticeRemoval('Catatan dihapus.', {
      removal: this.#enqueue(`n${id}`, () => this.#deleteNote(id)),
      failed: 'Catatan gagal dihapus.',
      putBack: () => this.#editPageNotes((all) => [...all.filter((o) => o.id !== id), note]),
      again: () => this.removePageNote(id),
      restore: () => {
        const draft = newKey()
        const target = { kind: 'page', page, draft } as const
        // If the note is still there after all, it is only changed to the same.
        this.#keep({ target, body, is_public, page, note_id: id, auto: true })
        return (settled) => this.#saveRestored(draft, settled)
      },
      restored: 'Catatan kembali.',
    })
  }

  /** Only the note; the highlight stays. */
  removeHighlightNote(key: string): void {
    const item = this.#current().highlights.find((highlight) => highlight.key === key)
    const note = item?.note
    if (!note) return
    this.#setHighlightNote(key, null)
    this.#noticeRemoval('Catatan dihapus.', {
      removal: this.#enqueue(key, () => this.#deleteNote(note.id)),
      failed: 'Catatan gagal dihapus.',
      putBack: () => this.#setHighlightNote(key, note),
      again: () => this.removeHighlightNote(key),
      restore: () => {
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
        return (settled) => this.#saveRestored(key, settled)
      },
      restored: 'Catatan kembali.',
    })
  }

  // ---- Bookmarks ------------------------------------------------------------------------------

  addBookmark(page: number, label = ''): void {
    if (this.#data()?.bookmarks.some((bookmark) => bookmark.page === page)) return
    const waiting: Bookmark = {
      id: -page, // until the server has given it one
      book_id: this.#bookId,
      page,
      label,
      created_at: new Date().toISOString(),
    }
    this.#editBookmarks((all) => [...all, waiting])
    this.#enqueue(`b${page}`, async () => {
      let saved: Bookmark | undefined
      await this.#settle(
        async () => {
          saved = await this.#send(() =>
            api.POST('/api/bookmarks', { body: { book_id: this.#bookId, page, label } }),
          )
        },
        ({ bookmarks }) => (saved = bookmarks.find((other) => other.page === page)) !== undefined,
      )
      const bookmark = saved!
      this.#editBookmarks((all) =>
        all.map((other) =>
          other.page === page ? { ...bookmark, label: other.label || bookmark.label } : other,
        ),
      )
      this.#ids.set(`b${page}`, bookmark.id)
    }).catch((error: unknown) => {
      this.#editBookmarks((all) => all.filter((other) => other.id !== waiting.id))
      this.#noticeFailure('Bookmark gagal disimpan.', error, () => this.addBookmark(page, label))
    })
  }

  removeBookmark(page: number): void {
    const bookmark = this.#data()?.bookmarks.find((other) => other.page === page)
    if (!bookmark) return
    this.#editBookmarks((all) => all.filter((other) => other.page !== page))
    const removal = this.#enqueue(`b${page}`, async () => {
      const id = bookmark.id > 0 ? bookmark.id : this.#ids.get(`b${page}`)
      if (id === undefined) return
      await this.#delete(
        () => api.DELETE('/api/bookmarks/{bookmarkId}', { params: { path: { bookmarkId: id } } }),
        ({ bookmarks }) => bookmarks.some((other) => other.id === id),
      )
    })
    this.#noticeRemoval(`Bookmark halaman ${page} dihapus.`, {
      removal,
      failed: 'Bookmark gagal dihapus.',
      putBack: () =>
        this.#editBookmarks((all) => [...all.filter((other) => other.page !== page), bookmark]),
      again: () => this.removeBookmark(page),
      restore: () => async (settled) => {
        await settled
        this.addBookmark(page, bookmark.label)
      },
    })
  }

  setBookmarkLabel(page: number, label: string): void {
    const find = () => this.#data()?.bookmarks.find((bookmark) => bookmark.page === page)
    this.#change({
      name: `b${page}.label`,
      queue: `b${page}`,
      read: () => find()?.label,
      write: (next) =>
        this.#editBookmarks((all) =>
          all.map((bookmark) => (bookmark.page === page ? { ...bookmark, label: next } : bookmark)),
        ),
      value: label,
      send: async () => {
        const bookmarkId = find()?.id
        if (bookmarkId === undefined || bookmarkId < 0) return
        await this.#send(() =>
          api.PATCH('/api/bookmarks/{bookmarkId}', {
            params: { path: { bookmarkId } },
            body: { label },
          }),
        )
      },
      stored: ({ bookmarks }) => bookmarks.find((bookmark) => bookmark.page === page)?.label,
      gone: () => this.#editBookmarks((all) => all.filter((bookmark) => bookmark.page !== page)),
      goneText: 'Bookmark ini sudah dihapus di perangkat lain.',
      failed: 'Label gagal disimpan.',
    })
  }

  // ---- Sending --------------------------------------------------------------------------------

  #fetch(signal?: AbortSignal): Promise<BookAnnotations> {
    return unwrap(
      api.GET('/api/books/{bookId}/annotations', {
        params: { path: { bookId: this.#bookId } },
        signal,
      }),
    )
  }

  /** The client checks the session, but not whose annotation this is: the account may have changed. */
  async #send<T>(
    call: () => Promise<{ data?: T; error?: unknown; response: Response }>,
  ): Promise<T> {
    if (this.#client.getQueryData(currentUserQuery.queryKey)?.id !== this.#userId) {
      throw new ApiError({ status: 401, code: 'session_changed', message: 'Akun sudah berganti.' })
    }
    return unwrap(call())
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
      this.#onNotice({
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
      const { page, color, quote, rects, is_public } = entry
      this.outbox.put(key, {
        ...entry,
        tried: true,
        sent_public: entry.sent_public === true || is_public,
        failed: false,
      })
      let created: Highlight
      try {
        created =
          (await this.#findReplaced(entry)) ??
          (entry.tried ? await this.#findTwin(entry) : undefined) ??
          (await this.#send(() =>
            api.POST('/api/highlights', {
              body: { book_id: this.#bookId, page, color, quote, rects, is_public },
            }),
          ))
      } catch (error) {
        const now = this.outbox.get(key)
        if (now && isRefused(error)) this.outbox.remove(key)
        else if (now) this.outbox.put(key, { ...now, failed: true })
        throw error
      }
      return this.#accept(key, created)
    })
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
    if (wanted) {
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
    const { highlights } = await this.#fetch()
    return highlights.find((other) => isSameText({ ...other, rects: asRects(other.rects) }, entry))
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
      () => api.DELETE('/api/notes/{noteId}', { params: { path: { noteId } } }),
      ({ highlights, page_notes }) =>
        page_notes.some(({ id }) => id === noteId) ||
        highlights.some(({ note }) => note?.id === noteId),
    )
  }

  /** Remembers what is about to be sent, on the disk: the answer may be lost together with the tab. */
  #rememberAttempt(draft: NoteDraft, known: number[]): void {
    const name = draftName(draft.target)
    const attempt = { body: draft.body, known }
    this.drafts.put(name, { ...(this.drafts.get(name) ?? draft), attempt })
  }

  #forgetAttempt(name: string, change: Partial<NoteDraft> = {}): void {
    const draft = this.drafts.get(name)
    if (draft) this.drafts.put(name, { ...draft, attempt: undefined, ...change })
  }

  async #saveHighlightNote(key: string, body: string): Promise<void> {
    const highlightId = await this.#create(key)
    if (highlightId === null) throw notFound()
    const target = { kind: 'highlight', key } as const
    const cached = this.#data()?.highlights.find(({ id }) => id === highlightId)
    const sent = this.drafts.get(key)?.attempt?.body
    try {
      if (cached?.note) {
        const note = await this.#patchNote(cached.note.id, { body }).catch((error: unknown) => {
          if (!hasStatus(error, 404)) throw error
          return null // the note was deleted on another device; the text is still wanted
        })
        if (note) return this.#setHighlightNote(key, note)
      }
      const page = cached?.page ?? this.drafts.get(key)?.page ?? 1
      this.#rememberAttempt({ target, body, is_public: false, page }, [])
      const note = await this.#send(() =>
        api.POST('/api/notes', {
          body: { book_id: this.#bookId, highlight_id: highlightId, body },
        }),
      )
      this.#forgetAttempt(key)
      this.#setHighlightNote(key, note)
    } catch (error) {
      if (!isUnclear(error)) this.#forgetAttempt(key)
      if (hasStatus(error, 404)) this.#dropHighlight(key)
      if (!hasStatus(error, 409)) throw error
      const other = (await this.#fetch()).highlights.find(({ id }) => id === highlightId)?.note
      if (other) this.#setHighlightNote(key, other)
      // An earlier attempt of our own whose answer was lost.
      if (other && isSameBody(other.body, body)) return
      if (!other || sent === undefined || !isSameBody(other.body, sent)) throw error
      this.#setHighlightNote(key, await this.#patchNote(other.id, { body }))
    }
  }

  async #savePageNote(
    target: Exclude<NoteTarget, { kind: 'highlight' }>,
    body: string,
    is_public: boolean,
  ): Promise<void> {
    const name = draftName(target)
    const draft = this.drafts.get(name)
    const cached = (id: number) => this.#data()?.page_notes.find((note) => note.id === id)
    let id = target.kind === 'note' ? target.id : (draft?.note_id ?? this.#noteIds.get(name))
    const page =
      target.kind === 'page' ? target.page : (cached(target.id)?.page ?? draft?.page ?? null)
    if (page === null) throw notFound()
    if (id === undefined && draft?.attempt) {
      id = findArrived(await this.#fetch(), page, draft.attempt)?.id
      this.#forgetAttempt(name, { note_id: id })
    }
    const store = (note: Note) => {
      this.#editPageNotes((all) => [
        ...all.filter((other) => other.id !== note.id && other.id !== id),
        note,
      ])
      this.#setDoubt(`n${note.id}`, false)
      if (target.kind !== 'page') return
      // What is typed from now on changes this note.
      this.#noteIds.set(name, note.id)
      this.#forgetAttempt(name, { note_id: note.id })
    }
    /** Undefined when there is no such note: deleted on another device, but the text is still wanted. */
    const change = async (noteId: number) => {
      let note: Note | undefined
      try {
        await this.#settle(
          async () => void (note = await this.#patchNote(noteId, { body, is_public })),
          ({ page_notes }) => {
            note = page_notes.find((other) => other.id === noteId)
            return note?.is_public === is_public && isSameBody(note.body, body)
          },
        )
      } catch (error) {
        const old = cached(noteId)
        if (error instanceof Unsettled && old && old.is_public !== is_public)
          this.#setDoubt(`n${noteId}`, true)
        if (!hasStatus(error, 404)) throw error
      }
      return note
    }
    if (id !== undefined) {
      let note = await change(id)
      if (!note && draft?.attempt) {
        // It was written anew before, but the answer got lost.
        const arrived = findArrived(await this.#fetch(), page, draft.attempt)
        if (arrived) note = await change(arrived.id)
      }
      if (note) return store(note)
    }
    const known = this.#data()?.page_notes.map((note) => note.id) ?? []
    this.#rememberAttempt({ target, body, is_public, page }, known)
    try {
      store(
        await this.#send(() =>
          api.POST('/api/notes', { body: { book_id: this.#bookId, page, body, is_public } }),
        ),
      )
    } catch (error) {
      if (isUnclear(error)) this.#recheckLater()
      else this.#forgetAttempt(name)
      throw error
    }
  }

  /** Notes that did arrive without us knowing: their drafts are done, or change them from now on. */
  #recogniseNotes(data: BookAnnotations): void {
    for (const [name, draft] of Object.entries(this.drafts.snapshot())) {
      const { target, attempt, body, is_public } = draft
      if (!attempt) continue
      if (target.kind === 'highlight') {
        const id = this.#idOf(target.key) ?? draft.highlight_id
        const note = data.highlights.find((highlight) => highlight.id === id)?.note
        if (note && isSameBody(note.body, body)) this.drafts.remove(name)
        continue
      }
      const note = findArrived(data, draft.page, attempt)
      if (!note) continue
      this.#noteIds.set(name, note.id)
      if (isSameBody(note.body, body) && note.is_public === is_public) this.drafts.remove(name)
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
    this.#enqueue(options.queue, () =>
      this.#settle(options.send, (data) => options.stored(data) === value),
    ).then(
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
      const draft = this.drafts.get(name)
      // Trying again would not help; it stays among the drafts.
      if (draft && isRefused(error)) this.drafts.put(name, { ...draft, auto: undefined })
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
      this.#noticeFailure(text, error, () => void this.retryUnsaved())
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
  #dropHighlight(key: string): void {
    this.#editHighlights((all) => all.filter(({ id }) => this.#keyOf(id) !== key))
  }
}

/** The page note that a request without an answer made after all. */
const findArrived = (
  { page_notes }: BookAnnotations,
  page: number,
  { body, known }: NonNullable<NoteDraft['attempt']>,
) =>
  page_notes.find(
    (note) => note.page === page && isSameBody(note.body, body) && !known.includes(note.id),
  )

const visibilityFailed = (what: string, isPublic: boolean) =>
  isPublic ? `${what} masih privat.` : `${what} masih publik.`

const notFound = () =>
  new ApiError({ status: 404, code: 'not_found', message: 'Data tidak ditemukan.' })

/** Not `crypto.randomUUID`, which is missing without HTTPS. */
const newKey = () => `x${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
