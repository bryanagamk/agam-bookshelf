import { onlineManager, type QueryClient } from '@tanstack/react-query'
import { renderHook } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { startSession, type User } from '@/features/auth/current-user'
import { sendAll } from '@/features/offline/sync'
import { pendingTotal, usePendingChanges } from '@/lib/pending'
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
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retryDelay: 0 } })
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
    'a removed highlight whose words are marked again, with a note',
    async ({ store, key }) => {
      store.removeHighlight(key)
      const [again] = store.addHighlights([words(1)], 'green')
      await store.saveNote({ kind: 'highlight', key: again }, 'sekali lagi', false)
    },
    { highlights: [{ quote: 'kutipan 1', color: 'green', note: { body: 'sekali lagi' } }] },
  ],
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
  [
    'a removed page note that is written again',
    async ({ store, note }) => {
      store.removePageNote(note)
      await store.saveNote(store.newPageNote(4), 'halaman', false)
    },
    { page_notes: [{ body: 'halaman', page: 4 }] },
  ],
  [
    'a removed bookmark that is set again',
    ({ store }) => {
      store.removeBookmark(5)
      store.addBookmark(5, 'lagi')
    },
    { bookmarks: [{ page: 5, label: 'lagi' }] },
  ],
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

  const BOTH = ['this server', 'an older server']
  const ON_BOTH = BOTH.flatMap((name) => EDITS.map((edit) => [name, ...edit] as const))
  it.each(ON_BOTH)('%s, %s: once, although the answer got lost and the app was closed', async (name, _, edit, expected) => {
    if (name === BOTH[1]) backend.ignoreKeys()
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

describe('made anew while the deletion cannot be sent', () => {
  /** The server refuses to delete for now, but takes everything else. */
  async function connectWithoutDeleting(store: Awaited<ReturnType<typeof open>>['store']) {
    onlineManager.setOnline(true)
    backend.failWhen((request) => request.method === 'DELETE', 503)
    await store.retryUnsaved(true)
  }
  const texts = () => backend.data.highlights.map(({ quote, note }) => [quote, note?.body])

  it('a highlight with a note', async () => {
    const { store, view, key } = await start()
    lose()
    store.removeHighlight(key)
    const [again] = store.addHighlights([words(1)], 'green')
    await store.saveNote({ kind: 'highlight', key: again }, 'sekali lagi', false)
    await connectWithoutDeleting(store)
    expect(view().highlights).toMatchObject([{ color: 'green', note: { body: 'sekali lagi' } }])
    reconnect()
    await store.retryUnsaved(true)
    expect(texts()).toEqual([['kutipan 1', 'sekali lagi']])
    expect(waiting()).toEqual([])
  })

  it('a highlight of which the server never confirmed the first', async () => {
    const { store, view } = await start()
    lose()
    const [first] = store.addHighlights([words(2)], 'red')
    reconnect()
    backend.loseAnswers(true)
    backend.failWhen((request) => request.method === 'GET' && backend.data.highlights.length > 1)
    await store.retryUnsaved(true)
    backend.loseAnswers(false)
    lose()
    expect(texts()).toHaveLength(2)
    store.removeHighlight(first)
    const [again] = store.addHighlights([words(2)], 'green')
    await store.saveNote({ kind: 'highlight', key: again }, 'sekali lagi', false)
    await connectWithoutDeleting(store)
    expect(view().highlights.map(({ quote, note }) => [quote, note?.body])).toEqual([
      ['kutipan 1', 'catatan'],
      ['kutipan 2', 'sekali lagi'],
    ])
    reconnect()
    await store.retryUnsaved(true)
    expect(texts()).toEqual([
      ['kutipan 1', 'catatan'],
      ['kutipan 2', 'sekali lagi'],
    ])
    expect(waiting()).toEqual([])
  })

  it('the same note of a highlight', async () => {
    const { store, view, key } = await start()
    lose()
    store.removeHighlightNote(key)
    await store.saveNote({ kind: 'highlight', key }, 'catatan', false)
    await connectWithoutDeleting(store)
    expect(view().highlights[0].note?.body).toBe('catatan')
    // Also when it is changed again now that there is a connection.
    expect(await store.saveNote({ kind: 'highlight', key }, 'catatan', false)).toBe('kept')
    await settle()
    reconnect()
    await store.retryUnsaved(true)
    expect(texts()).toEqual([['kutipan 1', 'catatan']])
    expect(waiting()).toEqual([])
  })

  it('a bookmark that was deleted, although the answer got lost', async () => {
    const { store } = await start()
    lose()
    store.removeBookmark(5)
    onlineManager.setOnline(true)
    backend.failWhen((request) => request.method === 'GET' && backend.data.bookmarks.length === 0)
    backend.loseAnswers(true)
    await store.retryUnsaved(true)
    backend.loseAnswers(false)
    lose()
    expect(backend.data.bookmarks).toEqual([])
    store.addBookmark(5, 'lagi')
    reconnect()
    await store.retryUnsaved(true)
    expect(backend.data.bookmarks).toMatchObject([{ page: 5, label: 'lagi' }])
  })
})

it('takes no more room with every attempt that the server refuses', async () => {
  const { store, key, note } = await start()
  lose()
  const text = 'x'.repeat(10_000)
  await store.saveNote({ kind: 'highlight', key }, text, false)
  await store.saveNote({ kind: 'note', id: note }, text, true)
  store.setColor(key, 'blue')
  store.setHighlightPublic(key, true)
  store.setBookmarkLabel(5, 'baru')
  onlineManager.setOnline(true)
  backend.failWhen(({ method }) => method !== 'GET', 500)
  const size = () => waiting().reduce((sum, name) => sum + localStorage.getItem(name)!.length, 0)
  const attempt = async () => {
    await store.retryUnsaved(true)
    await settle()
  }
  await attempt()
  await attempt()
  const before = size()
  for (let i = 0; i < 10; i++) await attempt()
  expect(size()).toBe(before)

  reconnect()
  await attempt()
  expect(waiting()).toEqual([])
  expect(backend.data).toMatchObject({
    highlights: [{ color: 'blue', is_public: true, note: { body: text } }],
    page_notes: [{ body: text, is_public: true }],
    bookmarks: [{ label: 'baru' }],
  })
})

it('a note stays private when making it public was undone, although the server has done that', async () => {
  const { store, note } = await start()
  lose()
  await store.saveNote({ kind: 'note', id: note }, 'diubah', true)
  onlineManager.setOnline(true)
  backend.failWhen((request) => request.method === 'GET' && backend.data.page_notes[0].is_public)
  backend.loseAnswers(true)
  await store.retryUnsaved(true)
  backend.loseAnswers(false)
  lose()
  expect(backend.data.page_notes[0].is_public).toBe(true)
  await store.saveNote({ kind: 'note', id: note }, 'diubah', false)
  reconnect()
  await store.retryUnsaved(true)
  expect(backend.data.page_notes).toMatchObject([{ body: 'diubah', is_public: false }])
  expect(waiting()).toEqual([])
})

/** The same numbers for the same seed. */
function dice(seed: number) {
  let state = seed
  return (sides: number) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0
    return (state >>> 8) % sides
  }
}

describe('in any order', () => {
  type Tab = Awaited<ReturnType<typeof open>>
  type Shown = ReturnType<Tab['view']>
  type Stored = typeof backend.data
  const summary = (
    highlights: Shown['highlights'] | Stored['highlights'],
    notes: Shown['pageNotes'] | Stored['page_notes'],
    bookmarks: Stored['bookmarks'],
  ) => ({
    highlights: highlights
      .map(({ quote, color, is_public, note }) => [quote, color, is_public, note?.body].join())
      .sort(),
    notes: notes.map(({ page, body, is_public }) => [page, body, is_public].join()).sort(),
    bookmarks: bookmarks.map(({ page, label }) => `${page} ${label}`).sort(),
  })
  const shownIn = (tab: Tab) => {
    const { highlights, pageNotes, bookmarks } = tab.view()
    const waiting = Object.values(tab.store.drafts.snapshot())
    // What may still be public is shown as such, also when it was made private here.
    const wanted = <T extends { id?: number; is_public: boolean; unsure: boolean }>(item: T): T => {
      const draft = waiting.find(({ target, note_id }) =>
        target.kind === 'note' ? target.id === item.id : !!item.id && note_id === item.id,
      )
      return { ...item, is_public: draft?.is_public ?? (item.is_public && !item.unsure) }
    }
    return summary(highlights.map(wanted), pageNotes.map(wanted), bookmarks)
  }
  const stored = () => {
    const { highlights, page_notes, bookmarks } = backend.data
    return summary(highlights, page_notes, bookmarks)
  }

  /** `mayRepeat`: a page may get the same text twice, which only keys can tell apart. */
  async function doSomething({ store, view }: Tab, roll: (sides: number) => number, mayRepeat: boolean) {
    const { highlights, pageNotes, bookmarks } = view()
    const one = <T>(all: T[]): T | undefined => all[roll(Math.max(1, all.length))]
    const text = `teks ${roll(3)}`
    const page = 4 + roll(2)
    // Twice the same text on one page may become one note, which loses nothing.
    const isTaken = (where: number) =>
      !mayRepeat &&
      pageNotes.some((note) => note.page === where && note.body === text)
    const action = roll(12)
    if (action < 3) {
      const [key] = store.addHighlights([words(1 + roll(2))], roll(2) ? 'red' : 'green')
      if (action === 0) await store.saveNote({ kind: 'highlight', key }, text, false)
    } else if (action < 7) {
      const item = one(highlights)
      if (!item) return
      if (action < 5) store.removeHighlight(item.key)
      else if (action === 5) store.removeHighlightNote(item.key)
      else store.setHighlightPublic(item.key, roll(2) === 1)
    } else if (action === 7) {
      if (!isTaken(page)) await store.saveNote(store.newPageNote(page), text, roll(2) === 1)
    } else if (action === 8) {
      const note = one(pageNotes)
      if (note?.target) store.removeWaitingNote(note.target)
      else if (note) store.removePageNote(note.id)
    } else if (action === 9) {
      const note = one(pageNotes)
      if (note && !isTaken(note.page))
        await store.saveNote(note.target ?? { kind: 'note', id: note.id }, text, roll(2) === 1)
    } else if (action === 10) store.addBookmark(page, text)
    else {
      const bookmark = one(bookmarks)
      if (bookmark && roll(2)) store.removeBookmark(bookmark.page)
      else if (bookmark) store.setBookmarkLabel(bookmark.page, text)
    }
  }

  /** Online for a few requests; the last one may arrive without its answer. */
  async function connectBriefly({ store }: Tab, roll: (sides: number) => number) {
    let left = roll(8)
    const losesLast = roll(2) === 1
    backend.failWhen(() => {
      if (left === 0) return true
      left -= 1
      backend.loseAnswers(left === 0 && losesLast)
      return false
    })
    onlineManager.setOnline(true)
    await store.retryUnsaved(true)
    backend.loseAnswers(false)
    lose()
  }

  // And some that have found something.
  const FOUND = [106, 301, 354, 399, 560, 1099, 1885, 2330, 2483]
  const SEEDS = [...Array.from({ length: 60 }, (_, index) => index + 1), ...FOUND]
  it.each([
    ...SEEDS.map((seed) => ['an older server', seed] as const),
    ...SEEDS.map((seed) => ['requests that arrive late', seed] as const),
  ])(
    'the server ends up with what was shown: %s (%i)',
    async (kind, seed) => {
      const roll = dice(seed)
      const isLate = kind === 'requests that arrive late'
      if (!isLate) backend.ignoreKeys()
      let tab: Tab = await start()
      if (isLate) backend.delayWhen(() => roll(3) === 0)
      lose()
      for (let step = 0; step < 14; step++) {
        if (isLate && roll(4) === 0) backend.arriveAll()
        if (roll(4)) await doSomething(tab, roll, isLate)
        else await connectBriefly(tab, roll)
        if (roll(5)) continue
        // Closed, and opened again with what the server has.
        backend.failWhen(null)
        tab = await open()
        lose()
      }
      const shown = shownIn(tab)
      reconnect()
      backend.delayWhen(null)
      await tab.store.retryUnsaved(true)
      await tab.store.retryUnsaved(true)
      expect(stored()).toEqual(shown)
      // Everything that is still on its way.
      backend.arriveAll()
      expect(stored()).toEqual(shown)
      expect(shownIn(tab)).toEqual(shown)
      expect(waiting()).toEqual([])
    },
  )
})

/**
 * The connection breaks while the first request is on its way. The app is opened again, asks the
 * server, is told that there is nothing, and sends it once more. Then the first one arrives.
 */
describe('a request that arrives after the server was asked about it', () => {
  type Tab = Awaited<ReturnType<typeof open>>
  /** `edit` offline, a first attempt that stays on its way, `between`, and a second one. */
  async function sendTwice(path: string, edit: (tab: Tab) => unknown, between?: (tab: Tab) => unknown) {
    const tab = await open()
    lose()
    await edit(tab)
    reconnect()
    const arrive = backend.delayNext(path)
    await tab.store.retryUnsaved(true)
    const next = await open()
    await between?.(next)
    await next.store.retryUnsaved(true)
    await settle()
    expect(waiting()).toEqual([])
    return { ...next, arrive }
  }
  const mark = ({ store }: Tab) => store.addHighlights([words(1)], 'yellow')
  const write = ({ store }: Tab) => store.saveNote(store.newPageNote(4), 'halaman', false)
  const stored = () => ({
    highlights: backend.data.highlights.map(({ quote, note }) => [quote, note?.body]),
    pageNotes: backend.data.page_notes.map(({ body }) => body),
    bookmarks: backend.data.bookmarks.map(({ page, label }) => [page, label]),
  })
  const nothing = { highlights: [], pageNotes: [], bookmarks: [] }

  it('a note of a highlight is there once', async () => {
    const { arrive } = await sendTwice('/api/notes', async (tab) => {
      const [key] = mark(tab)
      await tab.store.saveNote({ kind: 'highlight', key }, 'catatan', false)
    })
    arrive()
    expect(stored()).toEqual({ ...nothing, highlights: [['kutipan 1', 'catatan']] })
  })

  it('a bookmark is there once', async () => {
    const { arrive } = await sendTwice('/api/bookmarks', ({ store }) => store.addBookmark(5))
    arrive()
    expect(stored()).toEqual({ ...nothing, bookmarks: [[5, '']] })
  })

  it('a highlight is there once', async () => {
    const { arrive } = await sendTwice('/api/highlights', mark)
    arrive()
    expect(stored()).toEqual({ ...nothing, highlights: [['kutipan 1', undefined]] })
  })

  it('a page note is there once', async () => {
    const { arrive } = await sendTwice('/api/notes', write)
    arrive()
    expect(stored()).toEqual({ ...nothing, pageNotes: ['halaman'] })
  })

  it('a page note that was changed in between is there once', async () => {
    const { arrive } = await sendTwice('/api/notes', write, ({ store, view }) =>
      store.saveNote(view().pageNotes[0].target!, 'diubah', false),
    )
    arrive()
    expect(stored()).toEqual({ ...nothing, pageNotes: ['diubah'] })
  })

  it('a bookmark keeps its newer label', async () => {
    const { arrive } = await sendTwice(
      '/api/bookmarks',
      ({ store }) => store.addBookmark(5),
      ({ store }) => store.setBookmarkLabel(5, 'baru'),
    )
    expect(stored().bookmarks).toEqual([[5, 'baru']])
    arrive()
    expect(stored()).toEqual({ ...nothing, bookmarks: [[5, 'baru']] })
  })

  it.each<[string, string, (tab: Tab) => unknown, (tab: Tab) => unknown]>([
    ['highlight', 'highlights', mark, ({ store, view }) => store.removeHighlight(view().highlights[0].key)],
    ['page note', 'notes', write, ({ store, view }) => store.removePageNote(view().pageNotes[0].id)],
    ['bookmark', 'bookmarks', ({ store }) => store.addBookmark(5), ({ store }) => store.removeBookmark(5)],
  ])('a %s that was deleted meanwhile does not come back', async (_, path, edit, remove) => {
    const tab = await sendTwice(`/api/${path}`, edit)
    await remove(tab)
    await settle()
    expect(stored()).toEqual(nothing)
    tab.arrive()
    expect(stored()).toEqual(nothing)
  })

  it('a highlight that was deleted before the server confirmed it does not come back', async () => {
    const { arrive } = await sendTwice('/api/highlights', mark, ({ store, view }) =>
      store.removeHighlight(view().highlights[0].key),
    )
    expect(stored()).toEqual(nothing)
    arrive()
    expect(stored()).toEqual(nothing)
  })
  const onHighlight = async (tab: Tab) => {
    const [key] = mark(tab)
    await tab.store.saveNote({ kind: 'highlight', key }, 'catatan', false)
  }
  /** Path, what is made, how it is deleted, and what stays. */
  const REMOVALS: [string, string, (tab: Tab) => unknown, (tab: Tab) => unknown, object][] = [
    ['highlight', 'highlights', mark, ({ store, view }) => store.removeHighlight(view().highlights[0].key), nothing],
    ['page note', 'notes', write, ({ store, view }) => store.removeWaitingNote(view().pageNotes[0].target!), nothing],
    [
      'note of a highlight',
      'notes',
      onHighlight,
      ({ store, view }) => store.removeHighlightNote(view().highlights[0].key),
      { ...nothing, highlights: [['kutipan 1', undefined]] },
    ],
    ['bookmark', 'bookmarks', ({ store }) => store.addBookmark(5, 'lama'), ({ store }) => store.removeBookmark(5), nothing],
  ]
  it.each(REMOVALS.flatMap((removal) => [[true, ...removal] as const, [false, ...removal] as const]))(
    'offline: %s, a %s that was deleted before the server confirmed it does not come back',
    async (isOffline, _, path, edit, remove, left) => {
      const { arrive, view } = await sendTwice(`/api/${path}`, edit, async (tab) => {
        if (isOffline) lose()
        await remove(tab)
        await settle()
        reconnect()
      })
      expect(stored()).toEqual(left)
      arrive()
      expect(stored()).toEqual(left)
      expect(view().pageNotes).toEqual([])
    },
  )

  it.each(REMOVALS)('a %s that is restored after that is there once, with another key', async (_, path, edit, remove) => {
    const { arrive } = await sendTwice(`/api/${path}`, edit, async (tab) => {
      await remove(tab)
      await settle()
      undo()
      await settle()
    })
    const once = stored()
    expect(JSON.stringify(once)).toMatch(/kutipan 1|halaman|lama/)
    if (path === 'notes') expect(JSON.stringify(once)).toMatch(/halaman|catatan/)
    arrive()
    expect(stored()).toEqual(once)
    expect(once.highlights.length + once.pageNotes.length + once.bookmarks.length).toBe(1)
  })

  it.each([false, true])('a book that is hidden for a while loses nothing (sent before: %s)', async (wasSent) => {
    const before = await open()
    const [old] = before.store.addHighlights([words(9)], 'yellow')
    await settle()
    lose()
    before.store.removeHighlight(old)
    const [key] = before.store.addHighlights([words(1)], 'red')
    before.store.addHighlights([words(2)], 'red')
    await before.store.saveNote({ kind: 'highlight', key }, 'catatan', false)
    await before.store.saveNote(before.store.newPageNote(4), 'halaman', true)
    before.store.addBookmark(5, 'penting')
    onlineManager.setOnline(true)
    if (wasSent) {
      backend.failWhen(null)
      backend.delayWhen(() => true)
      await before.store.retryUnsaved(true)
      backend.delayWhen(null)
    }
    const data = structuredClone(backend.data)
    const keys = () =>
      new Set(waiting().flatMap((name) => localStorage.getItem(name)!.match(/"idem":"\w+"/g) ?? []))
    const known = keys()
    // The note gets its key when it is sent, the others at once.
    expect(known.size).toBe(wasSent ? 4 : 3)
    // Twice, because it may be hidden before or while things are sent.
    for (const isLate of [false, true]) {
      backend.failWhen(null)
      let isFirst = isLate
      backend.failWhen(() => {
        if (!isFirst) backend.hide(true)
        isFirst = false
        return false
      })
      await before.store.retryUnsaved(true)
      if (!isLate) expect(backend.data).toEqual(data)
      backend.failWhen(null)
      backend.hide(false)
    }
    known.forEach((idem) => expect([...keys()].join()).toContain(idem))
    const next = await open()
    await next.store.retryUnsaved(true)
    backend.arriveAll()
    expect(stored()).toEqual({
      highlights: [['kutipan 1', 'catatan'], ['kutipan 2', undefined]],
      pageNotes: ['halaman'],
      bookmarks: [[5, 'penting']],
    })
    expect(waiting()).toEqual([])
  })

  it('a highlight that is made while the book is hidden waits for it', async () => {
    const { store } = await open()
    backend.hide(true)
    const [key] = store.addHighlights([words(1)], 'red')
    await settle()
    // The text stays in the open sheet.
    const note = store.saveNote({ kind: 'highlight', key }, 'catatan', false)
    await expect(note).rejects.toMatchObject({ status: 404 })
    backend.hide(false)
    const next = await open()
    await next.store.retryUnsaved(false)
    expect(stored().highlights.map(([quote]) => quote)).toEqual(['kutipan 1'])
  })

  it('a draft that was thrown away does not come back as a note', async () => {
    const { store, view } = await open()
    const target = store.newPageNote(4)
    const arrive = backend.delayNext('/api/notes')
    await expect(store.saveNote(target, 'dibuang', false)).rejects.toMatchObject({ status: 0 })
    store.dropDraft(target)
    await settle()
    arrive()
    await store.refresh()
    expect(stored()).toEqual(nothing)
    expect(view().pageNotes).toEqual([])
    expect(waiting()).toEqual([])
  })

  it('a bookmark that could not be saved stays away, and can be tried again', async () => {
    const { store, view } = await open()
    const arrive = backend.delayNext('/api/bookmarks')
    store.addBookmark(5, 'lama')
    await settle()
    expect(view().bookmarks).toEqual([])
    const [failure] = notices
    expect(failure).toMatchObject({ tone: 'error', action: { label: 'Coba lagi' } })
    failure.action!.run()
    await settle()
    store.setBookmarkLabel(5, 'baru')
    await settle()
    arrive()
    expect(stored()).toEqual({ ...nothing, bookmarks: [[5, 'baru']] })
    expect(waiting()).toEqual([])
  })

  it('two page notes with the same text stay two, also when one is deleted', async () => {
    const twice = async (tab: Tab) => {
      await write(tab)
      await write(tab)
    }
    const { arrive, store, view } = await sendTwice('/api/notes', twice)
    expect(stored().pageNotes).toEqual(['halaman', 'halaman'])
    arrive()
    expect(stored().pageNotes).toEqual(['halaman', 'halaman'])
    store.removePageNote(view().pageNotes[0].id)
    await settle()
    expect(stored().pageNotes).toEqual(['halaman'])
  })

  it('one of two such notes can be deleted while neither is confirmed', async () => {
    const tab = await open()
    lose()
    await write(tab)
    await write(tab)
    reconnect()
    backend.loseAnswers(true)
    await tab.store.retryUnsaved(true)
    backend.loseAnswers(false)
    const next = await open()
    expect(next.view().pageNotes).toHaveLength(2)
    const [{ id, target }] = next.view().pageNotes
    if (target) next.store.removeWaitingNote(target)
    else next.store.removePageNote(id)
    await settle()
    await next.store.retryUnsaved(true)
    expect(stored().pageNotes).toEqual(['halaman'])
    expect(waiting()).toEqual([])
  })
})

describe('undoing the deletion of a bookmark keeps its label', () => {
  type Request = Parameters<NonNullable<Parameters<typeof backend.failWhen>[0]>>[0]
  const BREAKS: [string, () => (request: Request) => boolean][] = [
    ['before the label is sent', () => ({ method }) => method === 'PATCH'],
    ['for good before the label is sent', () => {
      let isLost = false
      return ({ method }) => (isLost ||= method === 'PATCH')
    }],
  ]
  it.each(BREAKS)('when the connection breaks %s', async (_, breaks) => {
    const { store, view } = await start()
    store.removeBookmark(5)
    await settle()
    backend.failWhen(breaks())
    undo()
    await settle()
    expect(backend.data.bookmarks).toMatchObject([{ page: 5, label: '' }])
    expect(view().bookmarks).toMatchObject([{ page: 5, label: 'lama' }])
    expect(notices.filter(({ tone }) => tone === 'error')).toEqual([])
    backend.failWhen(null)
    const next = await open()
    expect(next.view().bookmarks).toMatchObject([{ page: 5, label: 'lama' }])
    await next.store.retryUnsaved(true)
    expect(backend.data.bookmarks).toMatchObject([{ page: 5, label: 'lama' }])
    expect(waiting()).toEqual([])
  })

  it.each([true, false])('when no answer to the bookmark arrives (nor to anything else: %s)', async (isLost) => {
    const { store } = await start()
    store.removeBookmark(5)
    await settle()
    backend.loseAnswers(true)
    if (isLost) backend.failWhen(({ method }) => method === 'GET')
    undo()
    await settle()
    backend.loseAnswers(false)
    backend.failWhen(null)
    const next = await open()
    await next.store.retryUnsaved(true)
    expect(backend.data.bookmarks).toMatchObject([{ page: 5, label: 'lama' }])
    expect(waiting()).toEqual([])
  })

  it('when it arrives only after the user was told that it failed', async () => {
    const { store } = await start()
    store.removeBookmark(5)
    await settle()
    const arrive = backend.delayNext('/api/bookmarks')
    undo()
    await settle()
    expect(notices.at(-1)?.text).toMatch(/^Bookmark gagal/)
    arrive()
    const next = await open()
    await next.store.retryUnsaved(true)
    expect(backend.data.bookmarks).toMatchObject([{ page: 5, label: 'lama' }])
    expect(waiting()).toEqual([])
  })
})

describe('what a withdrawal has left behind', () => {
  type Tab = Awaited<ReturnType<typeof open>>
  const TEXT = `Dihapus sebelum terkirim (${'0123456789abcdef'.repeat(2)})`
  const mark = (part: object) => {
    const item = { ...words(1), book_id: BOOK, color: 'yellow', is_public: false, note: null }
    const id = backend.newId()
    backend.data.highlights.push({ ...item, quote: TEXT, rects: [[0, 0, 0.01, 0.01]], id, ...part } as never)
    return id
  }

  const MADE: [string, (tab: Tab) => unknown, (tab: Tab) => unknown][] = [
    [
      'highlight',
      ({ store }) => store.addHighlights([words(1)], 'red'),
      ({ store, view }) => store.removeHighlight(view().highlights[0].key),
    ],
    [
      'note',
      ({ store }) => store.saveNote({ kind: 'page', page: 4 }, 'dibuang', true).catch(() => {}),
      ({ store }) => store.dropDraft({ kind: 'page', page: 4 }),
    ],
  ]
  it.each(MADE)('is deleted when the annotations are loaded: a %s', async (_, make, remove) => {
    const tab = await open()
    backend.delayWhen(() => true)
    await make(tab)
    await settle()
    backend.delayWhen(null)
    // The key is used up, but the user leaves before what did that is deleted.
    backend.failWhen(({ method }) => method === 'DELETE')
    remove(tab)
    await settle()
    localStorage.clear()
    notices = []
    const left = () => JSON.stringify(backend.data).match(/Dihapus sebelum terkirim/g) ?? []
    // Also when it does not work the first time.
    for (const works of [false, true]) {
      expect(left()).toHaveLength(1)
      backend.failWhen(works ? null : ({ method }) => method === 'DELETE')
      const next = await open()
      await settle()
      expect(next.view()).toMatchObject({ highlights: [], pageNotes: [] })
    }
    expect(left()).toEqual([])
    // And the first request is still refused.
    backend.arriveAll()
    expect(backend.data).toMatchObject({ highlights: [], page_notes: [] })
    expect(notices.filter(({ tone }) => tone === 'error')).toEqual([])
  })

  it('is told apart from everything that the user has written', async () => {
    const marked = mark({})
    const notes = [
      [`${TEXT} `, 1],
      [`${TEXT}\n`, 1],
      [` ${TEXT}`, 1],
      [`Lihat: ${TEXT}`, 1],
      [`${TEXT}\nmilik saya`, 1],
      [TEXT.toUpperCase(), 1],
      [TEXT.replace('0', ''), 1],
      ['Dihapus sebelum terkirim', 1],
      [TEXT, 2],
      [TEXT, 1, true],
    ] as const
    for (const [body, page, isPublic] of notes) backend.addNote(null, body, page, isPublic)
    mark({ page: 2 })
    mark({ is_public: true })
    mark({ color: 'red' })
    mark({ rects: words(1).rects })
    mark({ quote: `${TEXT}.` })
    backend.addNote(mark({}), 'catatan pengguna')
    backend.addNote(mark({ ...words(3), quote: 'kutipan' }), TEXT)
    const before = structuredClone(backend.data)
    const { view } = await open()
    await settle()
    expect(backend.requests.filter((request) => !request.startsWith('GET'))).toEqual([
      `DELETE /api/highlights/${marked}`,
    ])
    expect(backend.data).toEqual({
      ...before,
      highlights: before.highlights.filter(({ id }) => id !== marked),
    })
    expect(view().pageNotes).toHaveLength(notes.length)
    expect(view().highlights).toHaveLength(7)
  })

  it('is left alone when the account changes meanwhile', async () => {
    const { client, store } = await open()
    mark({})
    backend.failWhen(({ method }) => {
      if (method === 'GET') startSession(client, { ...USER, id: 2 })
      return false
    })
    await expect(store.load()).rejects.toMatchObject({ code: 'session_changed' })
    await settle()
    expect(backend.data.highlights).toHaveLength(1)
    expect(backend.requests.join()).not.toContain('DELETE')
  })
})

describe('what is only being withdrawn', () => {
  type Tab = Awaited<ReturnType<typeof open>>
  const count = () => renderHook(() => usePendingChanges(USER.id, BOOK)).result.current
  /** Sent, but not confirmed; then the connection is gone. */
  async function unconfirmed(edit: (tab: Tab) => unknown) {
    const tab = await open()
    backend.delayWhen(() => true)
    await edit(tab)
    await settle()
    backend.delayWhen(null)
    lose()
    return tab
  }
  it.each<[string, (tab: Tab) => unknown, (tab: Tab) => unknown]>([
    [
      'a highlight',
      ({ store }) => store.addHighlights([words(1)], 'red'),
      ({ store, view }) => store.removeHighlight(view().highlights[0].key),
    ],
    [
      'the text of a note',
      ({ store }) => store.saveNote({ kind: 'page', page: 4 }, 'dibuang', true).catch(() => {}),
      ({ store }) => store.dropDraft({ kind: 'page', page: 4 }),
    ],
    ['a bookmark that failed', ({ store }) => store.addBookmark(5), () => {}],
  ])('is not counted, but still sent: %s', async (_, edit, remove) => {
    const tab = await unconfirmed(edit)
    await remove(tab)
    expect(waiting()).toEqual([`agam.reader.changes.${USER.id}.${BOOK}`])
    expect(count()).toBe(0)
    // Leaving the account would give it up, so there it does count.
    expect(pendingTotal(USER.id).changes).toBe(1)
    // What the user has changed does count.
    tab.store.addBookmark(6)
    expect(count()).toBe(1)
    tab.store.removeBookmark(6)

    reconnect()
    server.use(http.get(`*/api/books/${BOOK}`, () => HttpResponse.json({ id: BOOK })))
    await sendAll(tab.client, USER.id)
    backend.arriveAll()
    expect(waiting()).toEqual([])
    expect(backend.data.highlights).toEqual([])
    expect(backend.data.page_notes).toEqual([])
  })
})

describe('the key', () => {
  type Tab = Awaited<ReturnType<typeof open>>
  /** Everything is sent, but no answer arrives; then the app is opened again. */
  async function loseAnswers(edit: (tab: Tab) => unknown, meanwhile: () => void = () => {}) {
    const tab = await open()
    lose()
    await edit(tab)
    reconnect()
    backend.loseAnswers(true)
    await tab.store.retryUnsaved(true)
    expect(waiting()).not.toEqual([])
    meanwhile()
    backend.loseAnswers(false)
    notices = []
    const next = await open()
    await next.store.retryUnsaved(true)
    await settle()
    return next
  }

  it('is on the disk before it is sent, stays the same, and is a valid one', async () => {
    const tab = await open()
    lose()
    const [key] = tab.store.addHighlights([words(1)], 'yellow')
    await tab.store.saveNote({ kind: 'highlight', key }, 'catatan', false)
    await tab.store.saveNote(tab.store.newPageNote(4), 'halaman', false)
    tab.store.addBookmark(5)
    onlineManager.setOnline(true)
    const seen: Record<string, string[]> = {}
    backend.failWhen((request) => {
      if (request.method !== 'POST') return false
      const idem = request.headers.get('Idempotency-Key')!
      expect(idem).toMatch(/^[\w-]{8,64}$/)
      expect(waiting().map((name) => localStorage.getItem(name)).join()).toContain(idem)
      const path = new URL(request.url).pathname
      seen[path] = [...(seen[path] ?? []), idem]
      return seen[path].length < 3
    })
    for (let i = 0; i < 8; i++) await (await open()).store.retryUnsaved(true)
    expect(waiting()).toEqual([])
    // Both notes are at the same path.
    expect(new Set(seen['/api/highlights']).size).toBe(1)
    expect(new Set(seen['/api/bookmarks']).size).toBe(1)
    expect(new Set(seen['/api/notes']).size).toBe(2)
    expect(new Set(Object.values(seen).flat()).size).toBe(4)
  })

  it('is another one for what is made anew, and for another account', async () => {
    const { store, view } = await open()
    const makeAndDelete = async () => {
      const [key] = store.addHighlights([words(1)], 'yellow')
      await settle()
      store.removeHighlight(key)
      store.addBookmark(5)
      await settle()
      store.removeBookmark(5)
      await store.saveNote({ kind: 'page', page: 4 }, 'halaman', false)
      store.removePageNote(view().pageNotes[0].id)
      await settle()
      undo()
      await settle()
      store.removePageNote(view().pageNotes[0].id)
      await settle()
    }
    await makeAndDelete()
    await makeAndDelete()
    const other = await open(undefined, 2)
    other.store.addHighlights([words(1)], 'yellow')
    await settle()
    expect(backend.sentKeys).toHaveLength(9)
    expect(new Set(backend.sentKeys).size).toBe(9)
  })

  it('what was changed here after it was sent still goes there', async () => {
    const { store, view } = await open()
    lose()
    const [key] = store.addHighlights([words(1)], 'yellow')
    const target = store.newPageNote(4)
    await store.saveNote(target, 'halaman', false)
    onlineManager.setOnline(true)
    // The server gets it only between the question whether it is there and the second request.
    let isSecond = false
    backend.failWhen(({ method }) => {
      if (isSecond && method === 'POST') backend.arriveAll()
      return false
    })
    backend.delayWhen(() => !isSecond)
    await store.retryUnsaved(true)
    backend.delayWhen(null)
    isSecond = true
    store.setColor(key, 'red')
    store.setHighlightPublic(key, true)
    await store.saveNote(target, 'diubah', true)
    await store.retryUnsaved(true)
    await settle()
    const wanted = { highlights: [{ color: 'red', is_public: true }], page_notes: [{ body: 'diubah', is_public: true }] }
    expect(backend.data).toMatchObject(wanted)
    expect(backend.data.highlights).toHaveLength(1)
    expect(backend.data.page_notes).toHaveLength(1)
    expect(view().highlights).toMatchObject(wanted.highlights)
    expect(waiting()).toEqual([])
  })

  it('what another device has changed since stays, also that it is private', async () => {
    await loseAnswers(
      async ({ store }) => {
        const [key] = store.addHighlights([words(1)], 'yellow')
        store.setHighlightPublic(key, true)
        await store.saveNote(store.newPageNote(4), 'halaman', true)
      },
      () => {
        expect(backend.data).toMatchObject({ highlights: [{ is_public: true }], page_notes: [{ is_public: true }] })
        Object.assign(backend.data.highlights[0], { color: 'green', is_public: false })
        Object.assign(backend.data.page_notes[0], { body: 'dari laptop', is_public: false })
      },
    )
    expect(backend.data).toMatchObject({
      highlights: [{ color: 'green', is_public: false }],
      page_notes: [{ body: 'dari laptop', is_public: false }],
    })
    expect(backend.data.highlights).toHaveLength(1)
    expect(waiting()).toEqual([])
  })

  it('both texts stay when a note was changed on both devices', async () => {
    let target: ReturnType<Tab['store']['newPageNote']>
    await loseAnswers(
      ({ store }) => store.saveNote((target = store.newPageNote(4)), 'halaman', false),
      () => {
        backend.data.page_notes[0].body = 'dari laptop'
        const kept = `agam.reader.notes.${USER.id}.${BOOK}`
        const drafts = JSON.parse(localStorage.getItem(kept)!) as Record<string, { body: string }>
        expect(target.kind).toBe('page')
        Object.values(drafts)[0].body = 'diubah'
        localStorage.setItem(kept, JSON.stringify(drafts))
      },
    )
    expect(backend.data.page_notes.map(({ body }) => body)).toEqual(['dari laptop\n\ndiubah'])
    expect(waiting()).toEqual([])
  })

  it('no text is lost when another device has deleted it since', async () => {
    const next = await loseAnswers(
      async ({ store }) => {
        const [key] = store.addHighlights([words(1)], 'red')
        await store.saveNote({ kind: 'highlight', key }, 'catatan', false)
        await store.saveNote(store.newPageNote(4), 'halaman', false)
        store.addBookmark(5, 'penting')
      },
      () => Object.assign(backend.data, { highlights: [], page_notes: [], bookmarks: [] }),
    )
    const wanted = {
      highlights: [{ quote: 'kutipan 1', color: 'red', note: { body: 'catatan' } }],
      page_notes: [{ body: 'halaman' }],
      bookmarks: [{ page: 5, label: 'penting' }],
    }
    expect(backend.data).toMatchObject(wanted)
    expect(next.view().pageNotes).toHaveLength(1)
    expect(waiting()).toEqual([])
    expect(notices.filter(({ tone }) => tone === 'error')).toEqual([])
  })

  it('without a text it stays deleted, and that is said', async () => {
    const next = await loseAnswers(
      ({ store }) => {
        store.addHighlights([words(1)], 'red')
        store.addBookmark(5)
      },
      () => Object.assign(backend.data, { highlights: [], bookmarks: [] }),
    )
    expect(backend.data).toMatchObject({ highlights: [], bookmarks: [] })
    expect(next.view()).toMatchObject({ highlights: [], bookmarks: [] })
    expect(waiting()).toEqual([])
    expect(notices.map(({ text }) => text).join()).toMatch(/Bookmark halaman 5.*dihapus.*Highlight.*dihapus/s)
  })

  it('what an older version has sent without one is looked for first', async () => {
    const kept = (kind: string, entries: object) =>
      localStorage.setItem(`agam.reader.${kind}.${USER.id}.${BOOK}`, JSON.stringify(entries))
    const entry = { ...words(1), color: 'red', is_public: false, tried: true, failed: false }
    const page = { kind: 'page', page: 4, draft: 'p' }
    const attempt = { body: 'halaman', known: [] }
    const draft = { target: page, body: 'halaman', is_public: false, page: 4, auto: true, attempt }
    const other = { ...entry, ...words(2) }
    for (const hasArrived of [true, false]) {
      backend.reset()
      if (hasArrived) {
        backend.data.highlights.push({ ...words(1), id: 90, book_id: BOOK, color: 'red', is_public: false, note: null } as never)
        backend.addNote(null, 'halaman', 4)
      }
      kept('highlights', { a: entry, b: { ...other, tried: false } })
      kept('notes', { p: draft })
      kept('changes', { 'discard.c': { kind: 'discard', entry: { ...entry, ...words(3) } } })
      const { store } = await open()
      await store.retryUnsaved(true)
      expect(backend.data.highlights.map(({ quote }) => quote).sort()).toEqual(['kutipan 1', 'kutipan 2'])
      expect(backend.data.page_notes.map(({ body }) => body)).toEqual(['halaman'])
      expect(waiting()).toEqual([])
    }
  })
})
