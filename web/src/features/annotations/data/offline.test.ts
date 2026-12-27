import { onlineManager, type QueryClient } from '@tanstack/react-query'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { startSession, type User } from '@/features/auth/current-user'
import { forgetWork } from '@/lib/unsaved-work'
import { server } from '@/mocks/node'
import type { HighlightDraft } from '../engine'
import { fakeAnnotationApi } from './fakeApi'
import { annotationStore, KEPT } from './store'
import type { Notice } from './types'

const BOOK = 7
const USER = { id: 1, display_name: 'Uji' } as User
const words = (n: number): HighlightDraft => ({
  page: n,
  quote: `kutipan ${n}`,
  rects: [[0.1, n / 100, 0.5, 0.02]],
})
const settle = () => new Promise((resolve) => setTimeout(resolve, 30))
const backend = fakeAnnotationApi(BOOK)
let notices: Notice[]

/** Another tab, or the app after it was closed: only what is on the disk is still there. */
async function open(client: QueryClient = createQueryClient(), userId = USER.id) {
  startSession(client, { ...USER, id: userId })
  const store = annotationStore(client, userId, BOOK)
  store.listen((notice) => notices.push(notice))
  await client.fetchQuery({ queryKey: store.queryKey, queryFn: () => store.load() })
  const view = () => store.view(client.getQueryData(store.queryKey)!, store.outbox.snapshot())
  return { client, store, view }
}
const lose = () => {
  onlineManager.setOnline(false)
  backend.failWhen(() => true)
}
const reconnect = () => {
  onlineManager.setOnline(true)
  backend.failWhen(null)
}
const waiting = () =>
  Object.keys(localStorage).filter((key) => /^agam\.reader\.(highlights|notes|changes)/.test(key))
const undo = () => notices.findLast(({ action }) => action?.label === 'Urungkan')!.action!.run()

/** One of everything, on the server. */
async function start() {
  const tab = await open()
  const { store } = tab
  const [key] = store.addHighlights([words(1)], 'yellow')
  await settle()
  await store.saveNote({ kind: 'highlight', key }, 'catatan', false)
  await store.saveNote({ kind: 'page', page: 4 }, 'halaman', false)
  store.addBookmark(5, 'lama')
  await settle()
  const next = await open()
  notices = []
  return { ...next, key: next.view().highlights[0].key, note: next.view().pageNotes[0].id }
}

/** jsdom has no Web Locks. */
const held = new Map<string, Promise<unknown>>()
const locks = {
  request(name: string, run: () => Promise<unknown>) {
    const result = (held.get(name) ?? Promise.resolve()).then(run)
    held.set(
      name,
      result.catch(() => {}),
    )
    return result
  },
}

beforeAll(() => {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks })
  server.listen({ onUnhandledRequest: 'error' })
})
beforeEach(() => {
  localStorage.clear()
  notices = []
  backend.reset()
  server.use(...backend.handlers)
})
afterEach(() => {
  onlineManager.setOnline(true)
  vi.restoreAllMocks()
  server.resetHandlers()
})
afterAll(() => server.close())

/** Everything that can be done to the annotations of a book, and what the server has then. */
const EDITS: [string, (tab: Awaited<ReturnType<typeof start>>) => unknown, object][] = [
  [
    'a new highlight with a note',
    async ({ store }) => {
      const [key] = store.addHighlights([words(2)], 'green')
      store.setColor(key, 'red')
      await store.saveNote({ kind: 'highlight', key }, 'baru', false)
    },
    { highlights: [{}, { quote: 'kutipan 2', color: 'red', is_public: false, note: { body: 'baru' } }] },
  ],
  ['another colour', ({ store, key }) => store.setColor(key, 'blue'), { highlights: [{ color: 'blue' }] }],
  ['made public', ({ store, key }) => store.setHighlightPublic(key, true), { highlights: [{ is_public: true }] }],
  ['a deleted highlight', ({ store, key }) => store.removeHighlight(key), { highlights: [] }],
  [
    'a changed note of a highlight',
    ({ store, key }) => store.saveNote({ kind: 'highlight', key }, 'diubah', false),
    { highlights: [{ note: { body: 'diubah' } }] },
  ],
  ['a deleted note of a highlight', ({ store, key }) => store.removeHighlightNote(key), { highlights: [{ note: null }] }],
  [
    'a deleted note of a highlight, and a new one',
    async ({ store, key }) => {
      store.removeHighlightNote(key)
      await store.saveNote({ kind: 'highlight', key }, 'pengganti', false)
    },
    { highlights: [{ note: { body: 'pengganti' } }] },
  ],
  [
    'a new page note',
    ({ store }) => store.saveNote(store.newPageNote(9), 'sembilan', true),
    { page_notes: [{ body: 'halaman' }, { body: 'sembilan', page: 9, is_public: true }] },
  ],
  [
    'a changed page note',
    ({ store, note }) => store.saveNote({ kind: 'note', id: note }, 'diubah', true),
    { page_notes: [{ body: 'diubah', is_public: true }] },
  ],
  ['a page note made public', ({ store, note }) => store.setPageNotePublic(note, true), { page_notes: [{ is_public: true }] }],
  ['a deleted page note', ({ store, note }) => store.removePageNote(note), { page_notes: [] }],
  [
    'a new bookmark',
    ({ store }) => {
      store.addBookmark(8)
      store.setBookmarkLabel(8, 'delapan')
    },
    { bookmarks: [{ page: 5 }, { page: 8, label: 'delapan' }] },
  ],
  ['another label', ({ store }) => store.setBookmarkLabel(5, 'baru'), { bookmarks: [{ page: 5, label: 'baru' }] }],
  ['a deleted bookmark', ({ store }) => store.removeBookmark(5), { bookmarks: [] }],
]

describe('without a connection', () => {
  it.each(EDITS)('%s: shows, stays after closing the app, is sent once', async (_, edit, expected) => {
    const tab = await start()
    const before = JSON.stringify(backend.data)
    lose()
    await edit(tab)
    await settle()
    const shown = tab.view()
    expect(JSON.stringify(backend.data)).toBe(before)
    expect(notices.filter(({ tone }) => tone === 'error')).toEqual([])

    reconnect()
    const next = await open()
    // The same, from the disk alone.
    const plain = ({ highlights, pageNotes, bookmarks }: typeof shown) => ({
      highlights: highlights.map(({ quote, color, is_public, note }) => [quote, color, is_public, note?.body]),
      pageNotes: pageNotes.map(({ page, body, is_public }) => [page, body, is_public]),
      bookmarks: bookmarks.map(({ page, label }) => [page, label]),
    })
    expect(plain(next.view())).toEqual(plain(shown))
    await next.store.retryUnsaved(true)
    expect(backend.data).toMatchObject(expected)
    expect(waiting()).toEqual([])
    expect(plain(next.view())).toEqual(plain(shown))
    const sent = backend.requests.length
    await next.store.retryUnsaved(true)
    expect(backend.requests).toHaveLength(sent)
  })

  it.each(EDITS)('%s: once, although the answer got lost and the app was closed', async (_, edit, expected) => {
    const tab = await start()
    lose()
    await edit(tab)
    reconnect()
    // It arrives, but neither the answer nor any question after it.
    backend.loseAnswers(true)
    let isDown = false
    backend.failWhen((request) => {
      if (isDown) return true
      if (request.method !== 'GET') isDown = true
      return false
    })
    await (await open()).store.retryUnsaved(true)
    expect(waiting()).not.toEqual([])
    backend.loseAnswers(false)
    backend.failWhen(null)
    // As often as it takes: some of these need several requests.
    await (await open()).store.retryUnsaved(true)
    expect(backend.data).toMatchObject(expected)
    expect(waiting()).toEqual([])
  })

  it.each(EDITS)('%s: once from two tabs', async (_, edit, expected) => {
    const tab = await start()
    lose()
    await edit(tab)
    reconnect()
    const [one, two] = [await open(), await open()]
    await Promise.all([one.store.retryUnsaved(true), two.store.retryUnsaved(true)])
    expect(backend.data).toMatchObject(expected)
    expect(waiting()).toEqual([])
  })

  it.each(EDITS.filter(([name]) => name.startsWith('a deleted') && !name.includes('new one')))(
    '%s: can be undone, before and after it was sent',
    async (_, edit) => {
      for (const isSent of [false, true]) {
        localStorage.clear()
        backend.reset()
        const tab = await start()
        const shown = JSON.stringify(tab.view(), ['highlights', 'quote', 'note', 'body', 'pageNotes', 'bookmarks', 'label'])
        lose()
        await edit(tab)
        if (isSent) {
          reconnect()
          await tab.store.retryUnsaved(true)
          await settle()
        }
        undo()
        await settle()
        reconnect()
        await tab.store.retryUnsaved(true)
        await settle()
        expect(JSON.stringify(tab.view(), ['highlights', 'quote', 'note', 'body', 'pageNotes', 'bookmarks', 'label'])).toBe(shown)
        expect(backend.data.highlights).toHaveLength(1)
        expect(backend.data.page_notes).toHaveLength(1)
        expect(backend.data.bookmarks).toHaveLength(1)
        expect(waiting()).toEqual([])
      }
    },
  )

  it('says once that it is kept, not with every change', async () => {
    const { store, key } = await start()
    lose()
    store.setColor(key, 'red')
    store.addHighlights([words(2)], 'red')
    store.setBookmarkLabel(5, 'x')
    expect(notices).toEqual([{ tone: 'info', text: KEPT }])
  })

  it('leaves nothing to send when a change was taken back', async () => {
    const { store, key } = await start()
    lose()
    store.setColor(key, 'red')
    store.setColor(key, 'yellow')
    store.addBookmark(9)
    store.removeBookmark(9)
    const target = store.newPageNote(3)
    await store.saveNote(target, 'x', false)
    store.removeWaitingNote(target)
    expect(waiting()).toEqual([])
  })

  it('does not call something private that the server still shows', async () => {
    const { store, view, key } = await start()
    store.setHighlightPublic(key, true)
    await settle()
    lose()
    store.setHighlightPublic(key, false)
    expect(view().highlights).toMatchObject([{ is_public: true, unsure: true }])
    reconnect()
    await store.retryUnsaved(true)
    expect(view().highlights).toMatchObject([{ is_public: false, unsure: false }])
    expect(backend.data.highlights[0].is_public).toBe(false)
  })

  it('keeps typing apart from the text that is waiting', async () => {
    const { store, view } = await start()
    lose()
    const target = store.newPageNote(9)
    await store.saveNote(target, 'satu', false)
    store.putDraft({ target, body: 'satu dua', is_public: false, page: 9 })
    expect(view().pageNotes.at(-1)).toMatchObject({ body: 'satu', target })
    expect(store.draftOf(target)?.body).toBe('satu dua')
    reconnect()
    await store.retryUnsaved(true)
    expect(backend.data.page_notes.at(-1)).toMatchObject({ body: 'satu' })
    // Still there, and changes the same note once the user saves it.
    expect(store.draftOf(target)).toMatchObject({ body: 'satu dua' })
    await store.saveNote(target, 'satu dua', false)
    expect(backend.data.page_notes.map(({ body }) => body)).toEqual(['halaman', 'satu dua'])
    expect(waiting()).toEqual([])
  })
})

describe('with another device meanwhile', () => {
  it('keeps both texts of a note', async () => {
    const { store, key, note } = await start()
    lose()
    await store.saveNote({ kind: 'highlight', key }, 'dari ponsel', false)
    await store.saveNote({ kind: 'note', id: note }, 'dari ponsel', false)
    backend.data.highlights[0].note!.body = 'dari laptop'
    Object.assign(backend.data.page_notes[0], { body: 'dari laptop', is_public: true })
    reconnect()
    backend.loseAnswers(true)
    await store.retryUnsaved(true)
    backend.loseAnswers(false)
    await (await open()).store.retryUnsaved(true)
    const both = 'dari laptop\n\ndari ponsel'
    expect(backend.data.highlights[0].note?.body).toBe(both)
    // Only the text was changed here.
    expect(backend.data.page_notes).toMatchObject([{ body: both, is_public: true }])
    expect(waiting()).toEqual([])
  })

  it('keeps both notes when each device wrote the first one', async () => {
    const { store, view } = await open()
    store.addHighlights([words(1)], 'yellow')
    await settle()
    lose()
    await store.saveNote({ kind: 'highlight', key: view().highlights[0].key }, 'dari ponsel', false)
    backend.addNote(backend.data.highlights[0].id, 'dari laptop')
    reconnect()
    await store.retryUnsaved(true)
    expect(backend.data.highlights[0].note?.body).toBe('dari laptop\n\ndari ponsel')
  })

  it('does not mark the same words twice', async () => {
    const { store } = await open()
    lose()
    store.addHighlights([words(1)], 'red')
    const other = { ...words(1), id: 90, book_id: BOOK, color: 'yellow', is_public: true, note: null }
    backend.data.highlights.push(other as never)
    reconnect()
    await store.retryUnsaved(true)
    await settle()
    expect(backend.data.highlights).toMatchObject([{ id: 90, color: 'red', is_public: true }])
    expect(waiting()).toEqual([])
  })

  it('does not undo a newer change there after an answer that got lost here', async () => {
    const { store, key } = await start()
    lose()
    store.setColor(key, 'red')
    reconnect()
    backend.loseAnswers(true)
    let isDown = false
    backend.failWhen((request) => {
      if (isDown) return true
      isDown = request.method !== 'GET'
      return false
    })
    await store.retryUnsaved(true)
    expect(backend.data.highlights[0].color).toBe('red')
    backend.data.highlights[0].color = 'green'
    backend.failWhen(null)
    backend.loseAnswers(false)
    const next = await open()
    await next.store.retryUnsaved(true)
    expect(backend.data.highlights[0].color).toBe('green')
    expect(next.view().highlights[0].color).toBe('green')
    expect(waiting()).toEqual([])
  })

  it('says so when it is gone there, and never throws a text away', async () => {
    const { store, key, note } = await start()
    lose()
    store.setColor(key, 'red')
    await store.saveNote({ kind: 'highlight', key }, 'jangan hilang', false)
    await store.saveNote({ kind: 'note', id: note }, 'juga ini', false)
    store.setBookmarkLabel(5, 'x')
    Object.assign(backend.data, { highlights: [], page_notes: [], bookmarks: [] })
    reconnect()
    await store.retryUnsaved(true)
    expect(notices.map(({ text }) => text).join()).toMatch(/Highlight yang Anda ubah.*Bookmark halaman 5/s)
    // A page note stands on its own; a note without its highlight waits for a decision.
    expect(backend.data.page_notes).toMatchObject([{ body: 'juga ini' }])
    expect(Object.values(store.drafts.snapshot())).toMatchObject([{ body: 'jangan hilang' }])
    expect(store.hasTyped({ kind: 'highlight', key })).toBe(true)
  })

  it('tells what the server refuses', async () => {
    const { store, key } = await start()
    lose()
    store.setColor(key, 'red')
    reconnect()
    backend.failWhen((request) => request.method === 'PATCH', 422)
    await store.retryUnsaved(true)
    expect(notices.at(-1)).toMatchObject({ tone: 'error' })
    expect(waiting()).toEqual([])
  })
})

describe('the account', () => {
  const change = async () => {
    const tab = await start()
    lose()
    tab.store.setColor(tab.key, 'red')
    tab.store.addHighlights([words(2)], 'red')
    await tab.store.saveNote(tab.store.newPageNote(9), 'rahasia', false)
    return tab
  }

  it('keeps what is not sent when its session ends, for itself alone', async () => {
    const { store } = await change()
    const left = waiting()
    onlineManager.setOnline(true)
    server.use(
      http.all('*/api/*', () =>
        HttpResponse.json({ error: { code: 'unauthorized', message: 'x' } }, { status: 401 }),
      ),
    )
    await store.retryUnsaved(true)
    expect(waiting()).toEqual(left)

    // Somebody else, and then the same user again.
    server.use(...backend.handlers)
    reconnect()
    backend.requests.length = 0
    forgetWork(2)
    const other = await open(undefined, 2)
    await other.store.retryUnsaved(true)
    expect(other.store.changes.snapshot()).toEqual({})
    expect(other.store.outbox.snapshot()).toEqual({})
    expect(backend.requests.filter((request) => !request.startsWith('GET'))).toEqual([])
    expect(waiting()).toEqual(left)
    await (await open()).store.retryUnsaved(true)
    expect(backend.data).toMatchObject({
      highlights: [{ color: 'red' }, { quote: 'kutipan 2' }],
      page_notes: [{}, { body: 'rahasia' }],
    })
    expect(waiting()).toEqual([])
  })
})

