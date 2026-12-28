import { http, HttpResponse } from 'msw'
import type { BookAnnotations, Bookmark, Highlight, Note, PublicAnnotations } from './types'

type Body = Record<string, unknown>

/** For tests: the annotations API of one user and one book, with ways to fail. */
export function fakeAnnotationApi(bookId: number) {
  let nextId = 1
  let fails: ((request: Request, body: Body | null) => boolean) | null = null
  let failure = 0
  let answersLost = false
  let gate: Promise<void> | null = null
  let isLate = false
  let delayed: { path: string; arrive: () => void } | null = null
  let isStuck: ((path: string) => boolean) | null = null
  const stuck: (() => void)[] = []
  /** What the server knows by its idempotency key. */
  let keys = new Map<string, { path: string; id: number }>()
  let knowsKeys = true
  let isHidden = false
  /** The id that the last POST answered with. */
  let lastMade = 0
  const requests: string[] = []
  const now = () => new Date().toISOString()
  const empty = (): BookAnnotations => ({
    book_id: bookId,
    bookmarks: [],
    highlights: [],
    page_notes: [],
  })

  const emptyPublic = (): PublicAnnotations => ({ book_id: bookId, highlights: [], page_notes: [] })

  const api = {
    data: empty(),
    /** What others made public. */
    others: emptyPublic(),
    requests,
    /** The keys that were sent, with what they were for. */
    sentKeys: [] as string[],
    newId: () => nextId++,
    /** What was made there with this key, also when it was deleted since. */
    madeWith(path: string, key: string | undefined): number | undefined {
      const known = keys.get(key ?? '')
      return known?.path === path ? known.id : undefined
    },
    /** Sees every request, also those that fail. */
    onRequest: (() => {}) as (request: Request, body: Body | null) => void,
    /** A server from before the idempotency keys: it ignores them. */
    ignoreKeys() {
      knowsKeys = false
    },
    /** `status` 0: no connection. */
    failWhen(condition: typeof fails, status = 0) {
      fails = condition
      failure = status
    },
    /** Changes arrive, but the browser never learns that. */
    loseAnswers(lost: boolean) {
      answersLost = lost
    },
    /** Changes arrive at once, or with `late` like their answers: only after calling the result. */
    holdAnswers(late = false): () => void {
      isLate = late
      let release = () => {}
      gate = new Promise((resolve) => (release = resolve))
      return () => {
        gate = null
        release()
      }
    },
    /**
     * The next POST to `path` stays on its way: the browser sees a broken connection, and the
     * server gets it only when the result is called.
     */
    delayNext(path: string): () => void {
      const request = { path, arrive: () => {} }
      delayed = request
      return () => {
        if (delayed === request) throw new Error(`Nothing was sent to ${path}`)
        request.arrive()
      }
    },
    /** A POST as the server gets it. */
    receive: async (request: Request): Promise<Response> =>
      create(
        new URL(request.url).pathname,
        (await request.json()) as Body,
        request.headers.get('Idempotency-Key'),
      ),
    /** The book is private now, and not of this user: for them there is no such book. */
    hide(value: boolean) {
      isHidden = value
    },
    /** Like `delayNext`, for every POST that `condition` picks. They stay until `arriveAll`. */
    delayWhen(condition: typeof isStuck) {
      isStuck = condition
    },
    arriveAll() {
      stuck.splice(0).forEach((arrive) => arrive())
    },
    addNote(highlightId: number | null, body: string, page = 1, is_public = false): Note {
      const highlight = api.data.highlights.find(({ id }) => id === highlightId)
      const note: Note = {
        id: nextId++,
        book_id: bookId,
        highlight_id: highlightId,
        page: highlight?.page ?? page,
        body,
        is_public: highlight?.is_public ?? is_public,
        created_at: now(),
        updated_at: now(),
      }
      if (highlight) highlight.note = note
      else api.data.page_notes.push(note)
      return note
    },
    reset() {
      api.data = empty()
      api.others = emptyPublic()
      requests.length = 0
      fails = null
      answersLost = false
      gate = null
      delayed = null
      isStuck = null
      isHidden = false
      stuck.length = 0
      keys = new Map()
      knowsKeys = true
      api.sentKeys.length = 0
      api.onRequest = () => {}
    },
    handlers: [
      http.all('*/api/*', async ({ request }) => {
        const body = request.body ? ((await request.json()) as Body) : null
        const path = new URL(request.url).pathname
        const key = request.headers.get('Idempotency-Key')
        requests.push(`${request.method} ${path}`)
        if (key) api.sentKeys.push(key)
        api.onRequest(request, body)
        if (fails?.(request, body)) return failure ? error(failure, 'validation_failed') : HttpResponse.error()
        if (request.method === 'POST' && delayed?.path === path) {
          delayed.arrive = () => void create(path, body ?? {}, key)
          delayed = null
          return HttpResponse.error()
        }
        if (request.method === 'POST' && isStuck?.(path)) {
          stuck.push(() => void create(path, body ?? {}, key))
          return HttpResponse.error()
        }
        const isChange = request.method !== 'GET'
        if (isChange && gate && isLate) await gate
        const answer =
          request.method === 'POST'
            ? create(path, body ?? {}, key)
            : respond(request.method, path, body ?? {})
        // As it is now: the browser reads it later.
        const lost = answersLost
        if (isChange && gate) await gate
        return lost && isChange ? HttpResponse.error() : answer
      }),
    ],
  }

  const error = (status: number, code: string) =>
    HttpResponse.json({ error: { code, message: code } }, { status })

  /** As package annotation of the server does it. */
  function create(path: string, body: Body, key: string | null): Response {
    const isValidKey = !key || !knowsKeys || /^[\w-]{8,64}$/.test(key)
    const isValidPage = body.page !== 0
    if (!isValidKey || !isValidPage) {
      const fields = {
        ...(!isValidPage && { page: 'harus minimal 1' }),
        ...(!isValidKey && { 'Idempotency-Key': 'harus 8 sampai 64 karakter' }),
      }
      const details = { fields }
      return HttpResponse.json(
        { error: { code: 'validation_failed', message: 'Tidak valid', details } },
        { status: 422 },
      )
    }
    if (isHidden) return error(404, 'not_found')
    if (!key || !knowsKeys) return respond('POST', path, body)
    const known = keys.get(key)
    if (known && known.path !== path) {
      const details = { fields: { 'Idempotency-Key': 'sudah dipakai' } }
      return HttpResponse.json(
        { error: { code: 'validation_failed', message: 'Tidak valid', details } },
        { status: 422 },
      )
    }
    if (known) {
      const { highlights, page_notes, bookmarks } = api.data
      const notes = [...page_notes, ...highlights.map(({ note }) => note)]
      const all = path === '/api/notes' ? notes : path === '/api/highlights' ? highlights : bookmarks
      const item = all.find((other) => other?.id === known.id)
      return item ? HttpResponse.json(item) : error(410, 'not_found')
    }
    const answer = respond('POST', path, body)
    if (answer.ok) keys.set(key, { path, id: lastMade })
    return answer
  }

  function respond(method: string, path: string, body: Body): Response {
    if (isHidden) return error(404, 'not_found')
    const { data } = api
    if (path === `/api/books/${bookId}/annotations`) return HttpResponse.json(data)
    if (path === `/api/books/${bookId}/annotations/public`) return HttpResponse.json(api.others)
    const [, , kind, idText] = path.split('/')
    const id = Number(idText)
    const base = { id: 0, book_id: bookId, created_at: now(), updated_at: now() }
    if (method === 'POST') {
      if (kind === 'bookmarks') {
        const old = data.bookmarks.find(({ page }) => page === body.page)
        if (old) {
          if (body.label !== undefined) old.label = body.label as string
          lastMade = old.id
          return HttpResponse.json(old)
        }
        const label = (body.label as string | undefined) ?? ''
        const bookmark: Bookmark = { ...base, id: nextId++, page: body.page as number, label }
        data.bookmarks.push(bookmark)
        lastMade = bookmark.id
        return HttpResponse.json(bookmark, { status: 201 })
      }
      if (kind === 'highlights') {
        const highlight = { ...base, ...body, id: nextId++, note: null } as Highlight
        data.highlights.push(highlight)
        lastMade = highlight.id
        return HttpResponse.json(highlight, { status: 201 })
      }
      const highlightId = (body.highlight_id as number | undefined) ?? null
      const highlight = data.highlights.find((other) => other.id === highlightId)
      if (highlightId !== null && !highlight) return error(404, 'not_found')
      if (highlight?.note) return error(409, 'duplicate')
      const note = api.addNote(
        highlightId,
        body.body as string,
        body.page as number,
        body.is_public as boolean,
      )
      lastMade = note.id
      return HttpResponse.json(note, { status: 201 })
    }
    const lists = { bookmarks: data.bookmarks, highlights: data.highlights, notes: data.page_notes }
    const list = lists[kind as keyof typeof lists] as { id: number }[]
    const owner = data.highlights.find(({ note }) => kind === 'notes' && note?.id === id)
    const item = owner?.note ?? list.find((other) => other.id === id)
    const shared = (kind === 'highlights' ? api.others.highlights : api.others.page_notes) as {
      id: number
    }[]
    const moderated = shared.find((other) => other.id === id)
    if (!item && moderated && method === 'DELETE') {
      shared.splice(shared.indexOf(moderated), 1)
      return new HttpResponse(null, { status: 204 })
    }
    if (!item) return error(404, 'not_found')
    if (method === 'DELETE') {
      if (owner) owner.note = null
      else list.splice(list.indexOf(item), 1)
      return new HttpResponse(null, { status: 204 })
    }
    Object.assign(item, body)
    return HttpResponse.json(item)
  }
  return api
}
