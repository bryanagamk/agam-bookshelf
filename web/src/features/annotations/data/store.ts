import type { QueryClient } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import { ApiError, errorMessage } from '@/api/errors'
import { currentUserQuery } from '@/features/auth/current-user'
import type { HighlightColor, HighlightDraft, Rect } from '../engine'
import { LocalRecord } from './localRecord'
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
/** No answer that says what the server did. */
const isUnclear = (error: unknown) => !(error instanceof ApiError) || !isRefused(error)

/** Where the draft of a note is kept. */
const draftName = (target: NoteTarget): string =>
  target.kind === 'highlight'
    ? target.key
    : target.kind === 'note'
      ? `n${target.id}`
      : `p${target.page}`

/** Rects as they come from the API are arrays of four numbers. */
const asRects = (rects: number[][]) => rects as unknown as Rect[]

/** Down the page; notes about a page come before what is on it. */
export const byPosition = (a: HighlightItem, b: HighlightItem) =>
  a.page - b.page || a.rects[0][1] - b.rects[0][1] || a.rects[0][0] - b.rects[0][0]

/**
 * The user's own annotations of one book. Changes show at once and are sent in the background, one
 * after the other for each item. The query cache holds what the server has plus changes on their
 * way; new highlights stay in `outbox` until the server has confirmed them, and the text of notes
 * in `drafts`, so that neither gets lost without a connection.
 */
export class AnnotationStore {
  readonly queryKey: readonly unknown[]
  readonly outbox: LocalRecord<OutboxEntry>
  readonly drafts: LocalRecord<NoteDraft>
  #onNotice: (notice: Notice) => void = () => {}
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
  /** New page notes whose answer did not arrive, by draft. */
  readonly #unclearNotes = new Map<string, { body: string; known: ReadonlySet<number> }>()

  constructor(client: QueryClient, userId: number, bookId: number) {
    this.#client = client
    this.#userId = userId
    this.#bookId = bookId
    this.queryKey = ['annotations', userId, bookId]
    this.outbox = new LocalRecord<OutboxEntry>(
      `agam.reader.highlights.${userId}.${bookId}`,
      ({ page, quote, rects, color }) =>
        typeof page === 'number' &&
        typeof quote === 'string' &&
        typeof color === 'string' &&
        Array.isArray(rects) &&
        rects.length > 0,
    )
    this.drafts = new LocalRecord<NoteDraft>(
      `agam.reader.notes.${userId}.${bookId}`,
      ({ target, body, page }) =>
        typeof target === 'object' && typeof body === 'string' && typeof page === 'number',
    )
  }

  /** Where messages go: to the reader that is open. */
  listen(onNotice: (notice: Notice) => void): () => void {
    this.#onNotice = onNotice
    return () => {
      this.#onNotice = () => {}
    }
  }

  // ---- Reading --------------------------------------------------------------------------------

  /** For the query: waits for changes on their way, which the answer might not contain yet. */
  async load(signal?: AbortSignal): Promise<BookAnnotations> {
    for (;;) {
      if (this.#running > 0) await new Promise<void>((resolve) => this.#whenIdle.push(resolve))
      const version = this.#version
      const data = await this.#fetch(signal)
      if (version === this.#version) return data
    }
  }

  refresh(): Promise<void> {
    return this.#client.invalidateQueries({ queryKey: this.queryKey })
  }

  view(data: BookAnnotations, outbox: Readonly<Record<string, OutboxEntry>>): Annotations {
    const waiting = Object.entries(outbox).map(
      ([key, entry]): HighlightItem => ({
        key,
        page: entry.page,
        color: entry.color,
        quote: entry.quote,
        rects: entry.rects,
        is_public: entry.is_public,
        note: null,
        unsaved: entry.failed,
      }),
    )
    const saved = data.highlights.map(
      (highlight): HighlightItem => ({
        key: this.#keyOf(highlight.id),
        page: highlight.page,
        color: highlight.color,
        quote: highlight.quote,
        rects: asRects(highlight.rects),
        is_public: highlight.is_public,
        note: highlight.note,
        unsaved: false,
      }),
    )
    return {
      highlights: [...saved, ...waiting].sort(byPosition),
      pageNotes: data.page_notes.map(({ id, page, body, is_public }) => ({
        key: `n${id}`,
        id,
        page,
        body,
        is_public,
      })),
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
  }

  setColor(key: string, color: HighlightColor): void {
    this.#changeHighlight(key, { color }, 'Warna gagal diubah.')
  }

  setHighlightPublic(key: string, isPublic: boolean): void {
    this.#changeHighlight(
      key,
      { is_public: isPublic },
      isPublic ? 'Highlight masih privat.' : 'Highlight masih publik.',
    )
  }

  removeHighlight(key: string): void {
    const item = this.#current().highlights.find((highlight) => highlight.key === key)
    if (!item) return
    const entry = this.outbox.get(key)
    const cached = this.#data()?.highlights.find(({ id }) => this.#keyOf(id) === key)
    this.outbox.remove(key)
    this.#editHighlights((all) => all.filter((highlight) => highlight !== cached))
    const removal = this.#enqueue(key, async () => {
      const id =
        this.#ids.get(key) ??
        cached?.id ??
        // Offline this cannot be known; if it exists it comes back with the next loading.
        (entry?.tried
          ? await this.#findTwin(entry).then(
              (twin) => twin?.id,
              () => undefined,
            )
          : undefined)
      if (id === undefined) return // never reached the server
      await ignoreMissing(
        this.#send(() =>
          api.DELETE('/api/highlights/{highlightId}', { params: { path: { highlightId: id } } }),
        ),
      )
    })
    this.#noticeRemoval(item.note ? 'Highlight dan catatannya dihapus.' : 'Highlight dihapus.', {
      removal,
      failed: 'Highlight gagal dihapus.',
      putBack: () => {
        if (cached) this.#editHighlights((all) => [...all, cached])
        else if (entry) this.outbox.put(key, { ...entry, failed: true })
      },
      again: () => this.removeHighlight(key),
      restore: () => this.#restoreHighlight(item),
    })
  }

  // ---- Notes ----------------------------------------------------------------------------------

  draftOf(target: NoteTarget): NoteDraft | undefined {
    return this.drafts.get(draftName(target))
  }

  putDraft(draft: NoteDraft): void {
    this.drafts.put(draftName(draft.target), draft)
  }

  dropDraft(target: NoteTarget): void {
    this.drafts.remove(draftName(target))
  }

  /**
   * Saves a note and drops its draft. Rejects when that fails: the text must stay where the user is
   * typing it. 409 `duplicate`: another device gave this highlight a note, now loaded. 404: the
   * highlight is gone.
   */
  async saveNote(target: NoteTarget, body: string, isPublic: boolean): Promise<void> {
    const name = draftName(target)
    if (target.kind === 'highlight') {
      await this.#enqueue(target.key, () => this.#saveHighlightNote(target.key, body))
    } else {
      await this.#enqueue(name, () => this.#savePageNote(target, body, isPublic))
    }
    this.drafts.remove(name)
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
      gone: () => this.#editPageNotes((all) => all.filter((note) => note.id !== id)),
      goneText: 'Catatan ini sudah dihapus di perangkat lain.',
      failed: isPublic ? 'Catatan masih privat.' : 'Catatan masih publik.',
    })
  }

  removePageNote(id: number): void {
    const note = this.#data()?.page_notes.find((other) => other.id === id)
    if (!note) return
    this.#editPageNotes((all) => all.filter((other) => other.id !== id))
    this.#noticeRemoval('Catatan dihapus.', {
      removal: this.#enqueue(`n${id}`, () => this.#deleteNote(id)),
      failed: 'Catatan gagal dihapus.',
      putBack: () => this.#editPageNotes((all) => [...all, note]),
      again: () => this.removePageNote(id),
      restore: () =>
        this.#restoreNote({
          target: { kind: 'page', page: note.page },
          body: note.body,
          is_public: note.is_public,
          page: note.page,
        }),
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
      restore: () =>
        this.#restoreNote({
          target: { kind: 'highlight', key },
          body: note.body,
          is_public: false,
          page: note.page,
          quote: item.quote,
        }),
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
      const saved = await this.#send(() =>
        api.POST('/api/bookmarks', { body: { book_id: this.#bookId, page, label } }),
      )
      this.#editBookmarks((all) =>
        all.map((other) =>
          other.page === page ? { ...saved, label: other.label || saved.label } : other,
        ),
      )
      this.#ids.set(`b${page}`, saved.id)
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
      await ignoreMissing(
        this.#send(() =>
          api.DELETE('/api/bookmarks/{bookmarkId}', { params: { path: { bookmarkId: id } } }),
        ),
      )
    })
    this.#noticeRemoval(`Bookmark halaman ${page} dihapus.`, {
      removal,
      failed: 'Bookmark gagal dihapus.',
      putBack: () =>
        this.#editBookmarks((all) => [...all.filter((other) => other.page !== page), bookmark]),
      again: () => this.removeBookmark(page),
      restore: () => this.addBookmark(page, bookmark.label),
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

  #enqueue<T>(queue: string, operation: () => Promise<T>): Promise<T> {
    this.#running++
    this.#version++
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
    if (quiet || errors.length === 0 || errors.some(isSessionOver)) return
    const refused = errors.find(isRefused)
    if (refused) {
      this.#onNotice({ tone: 'error', text: `Highlight gagal disimpan. ${errorMessage(refused)}` })
      return
    }
    this.#onNotice({
      tone: 'error',
      text:
        errors.length === 1
          ? 'Highlight belum tersimpan. Periksa koneksi internet Anda.'
          : `${errors.length} highlight belum tersimpan. Periksa koneksi internet Anda.`,
      action: { label: 'Coba lagi', run: () => void this.retryUnsaved() },
    })
  }

  /** Sends one highlight of the outbox and gives its id. */
  async #create(key: string): Promise<number | null> {
    const entry = this.outbox.get(key)
    if (!entry) return this.#idOf(key)
    this.outbox.put(key, { ...entry, tried: true, failed: false })
    const { page, color, quote, rects, is_public } = entry
    let created: Highlight
    try {
      created =
        (entry.tried && (await this.#findTwin(entry))) ||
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
    this.#ids.set(key, created.id)
    this.#keys.set(created.id, key)
    const now = this.outbox.get(key)
    if (!now) return created.id // removed meanwhile; that waits in the queue
    // Together, so that the highlight is never drawn twice or not at all.
    this.#editHighlights((all) => [
      ...all.filter(({ id }) => id !== created.id),
      { ...created, color: now.color, is_public: now.is_public },
    ])
    this.outbox.remove(key)
    const body = { color: now.color, is_public: now.is_public }
    if (body.color !== created.color || body.is_public !== created.is_public) {
      await this.#patchHighlight(created.id, body).catch(() => void this.refresh())
    }
    return created.id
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

  #deleteNote(noteId: number) {
    return ignoreMissing(
      this.#send(() => api.DELETE('/api/notes/{noteId}', { params: { path: { noteId } } })),
    )
  }

  async #saveHighlightNote(key: string, body: string): Promise<void> {
    const highlightId = await this.#create(key)
    if (highlightId === null) throw notFound()
    const existing = this.#data()?.highlights.find(({ id }) => id === highlightId)?.note
    try {
      if (existing) {
        const note = await this.#patchNote(existing.id, { body }).catch((error: unknown) => {
          if (!hasStatus(error, 404)) throw error
          return null // the note was deleted on another device; the text is still wanted
        })
        if (note) return this.#setHighlightNote(key, note)
      }
      const note = await this.#send(() =>
        api.POST('/api/notes', {
          body: { book_id: this.#bookId, highlight_id: highlightId, body },
        }),
      )
      this.#setHighlightNote(key, note)
    } catch (error) {
      if (hasStatus(error, 404)) this.#dropHighlight(key)
      if (!hasStatus(error, 409)) throw error
      const other = (await this.#fetch()).highlights.find(({ id }) => id === highlightId)?.note
      if (other) this.#setHighlightNote(key, other)
      // An earlier attempt of our own whose answer was lost.
      if (other?.body !== body) throw error
    }
  }

  async #savePageNote(
    target: Exclude<NoteTarget, { kind: 'highlight' }>,
    body: string,
    is_public: boolean,
  ): Promise<void> {
    const old =
      target.kind === 'note'
        ? this.#data()?.page_notes.find(({ id }) => id === target.id)
        : undefined
    const store = (note: Note) =>
      this.#editPageNotes((all) => [
        ...all.filter(({ id }) => id !== note.id && id !== old?.id),
        note,
      ])
    if (old) {
      const note = await this.#patchNote(old.id, { body, is_public }).catch((error: unknown) => {
        if (!hasStatus(error, 404)) throw error
        return null // deleted on another device; the text is still wanted
      })
      if (note) return store(note)
    }
    const page = target.kind === 'page' ? target.page : old?.page
    if (page === undefined) throw notFound()
    const name = draftName(target)
    const unclear = this.#unclearNotes.get(name)
    if (unclear) {
      const arrived = (await this.#fetch()).page_notes.find(
        (note) => note.page === page && note.body === unclear.body && !unclear.known.has(note.id),
      )
      this.#unclearNotes.delete(name)
      if (arrived) return store(await this.#patchNote(arrived.id, { body, is_public }))
    }
    try {
      store(
        await this.#send(() =>
          api.POST('/api/notes', { body: { book_id: this.#bookId, page, body, is_public } }),
        ),
      )
    } catch (error) {
      if (isUnclear(error)) {
        const known = new Set(this.#data()?.page_notes.map(({ id }) => id))
        this.#unclearNotes.set(name, { body, known })
      }
      throw error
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
      gone: () => this.#dropHighlight(key),
      goneText: 'Highlight ini sudah dihapus di perangkat lain.',
      failed,
    })
  }

  /** Shows a value at once; goes back to the last one the server has when it cannot be saved. */
  #change<T>(options: {
    name: string
    queue: string
    read: () => T | undefined
    write: (value: T) => void
    value: T
    send: () => Promise<unknown>
    gone: () => void
    goneText: string
    failed: string
  }): void {
    const { name, read, write, value } = options
    const old = read()
    if (old === undefined || old === value) return
    if (!this.#confirmed.has(name)) this.#confirmed.set(name, old)
    write(value)
    this.#enqueue(options.queue, options.send).then(
      () => this.#confirmed.set(name, value),
      (error: unknown) => {
        if (hasStatus(error, 404)) {
          options.gone()
          this.#onNotice({ tone: 'info', text: options.goneText })
          return
        }
        if (read() !== value) return // changed again meanwhile
        write((this.#confirmed.has(name) ? this.#confirmed.get(name) : old) as T)
        this.#noticeFailure(options.failed, error, () => this.#change(options))
      },
    )
  }

  // ---- Undo and messages ----------------------------------------------------------------------

  #noticeRemoval(
    text: string,
    options: {
      removal: Promise<unknown>
      failed: string
      putBack: () => void
      again: () => void
      restore: () => void
    },
  ): void {
    const removed = options.removal.then(
      () => true,
      (error: unknown) => {
        options.putBack()
        this.#noticeFailure(options.failed, error, options.again)
        return false
      },
    )
    // The server forgets at once, which matters for what was public; undoing makes a new one.
    const undo = async () => {
      if (await removed) options.restore()
    }
    this.#onNotice({ tone: 'info', text, action: { label: 'Urungkan', run: () => void undo() } })
  }

  #noticeFailure(text: string, error: unknown, again: () => void): void {
    if (isSessionOver(error)) return
    this.#onNotice({
      tone: 'error',
      text: `${text} ${errorMessage(error)}`,
      action: isRefused(error) ? undefined : { label: 'Coba lagi', run: again },
    })
  }

  #restoreHighlight({ page, color, quote, rects, is_public, note }: HighlightItem): void {
    const key = newKey()
    this.outbox.put(key, { page, color, quote, rects, is_public, tried: false, failed: false })
    if (note) {
      const target = { kind: 'highlight', key } as const
      // Creates the highlight as well.
      this.#restoreNote({ target, body: note.body, is_public: false, page, quote })
    } else {
      void this.#createAll([key])
    }
  }

  /** As a draft first: without a connection the text must not be gone. */
  #restoreNote(draft: NoteDraft): void {
    this.putDraft(draft)
    this.saveNote(draft.target, draft.body, draft.is_public).catch((error: unknown) =>
      this.#noticeFailure('Catatan belum tersimpan, teksnya ada di draf.', error, () =>
        this.#restoreNote(draft),
      ),
    )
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

/** Deleted already, for instance on another device. */
async function ignoreMissing(call: Promise<unknown>): Promise<void> {
  await call.catch((error: unknown) => {
    if (!hasStatus(error, 404)) throw error
  })
}

const notFound = () =>
  new ApiError({ status: 404, code: 'not_found', message: 'Data tidak ditemukan.' })

/** Not `crypto.randomUUID`, which is missing without HTTPS. */
const newKey = () => `x${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
