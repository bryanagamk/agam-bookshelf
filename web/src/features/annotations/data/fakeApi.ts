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
    },
    handlers: [
      http.all('*/api/*', async ({ request }) => {
        const body = request.body ? ((await request.json()) as Body) : null
        const path = new URL(request.url).pathname
        requests.push(`${request.method} ${path}`)
        if (fails?.(request, body)) return failure ? error(failure, 'validation_failed') : HttpResponse.error()
        if (request.method === 'POST' && delayed?.path === path) {
          delayed.arrive = () => void respond('POST', path, body ?? {})
          delayed = null
          return HttpResponse.error()
        }
        const isChange = request.method !== 'GET'
        if (isChange && gate && isLate) await gate
        const answer = respond(request.method, path, body ?? {})
        // As it is now: the browser reads it later.
        const lost = answersLost
        if (isChange && gate) await gate
        return lost && isChange ? HttpResponse.error() : answer
      }),
    ],
  }

  const error = (status: number, code: string) =>
    HttpResponse.json({ error: { code, message: code } }, { status })

  function respond(method: string, path: string, body: Body): Response {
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
          return HttpResponse.json(old)
        }
        const bookmark = { ...base, id: nextId++, page: body.page, label: body.label } as Bookmark
        data.bookmarks.push(bookmark)
        return HttpResponse.json(bookmark, { status: 201 })
      }
      if (kind === 'highlights') {
        const highlight = { ...base, ...body, id: nextId++, note: null } as Highlight
        data.highlights.push(highlight)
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
