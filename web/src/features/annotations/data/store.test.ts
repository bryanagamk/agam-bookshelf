import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { currentUserQuery, startSession, type User } from '@/features/auth/current-user'
import { server } from '@/mocks/node'
import type { HighlightDraft } from '../engine'
import { AnnotationStore } from './store'
import { fakeAnnotationApi } from './fakeApi'
import type { Notice } from './types'

const BOOK = 7
const USER = { id: 1, display_name: 'Uji' } as User
const draft = (n: number, page = n): HighlightDraft => ({
  page,
  quote: `kutipan ${n}`,
  rects: [[0.1, n / 100, 0.5, 0.02]],
})
const settle = () => new Promise((resolve) => setTimeout(resolve, 30))

const backend = fakeAnnotationApi(BOOK)
let notices: Notice[]

async function open(userId = USER.id) {
  const client = createQueryClient()
  startSession(client, { ...USER, id: userId })
  const store = new AnnotationStore(client, userId, BOOK)
  store.onNotice = (notice) => notices.push(notice)
  await client.fetchQuery({ queryKey: store.queryKey, queryFn: () => store.load() })
  const view = () => store.view(client.getQueryData(store.queryKey)!, store.outbox.snapshot())
  return { client, store, view }
}
const lastNotice = () => notices.at(-1)!

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  localStorage.clear()
  notices = []
  backend.reset()
  server.use(...backend.handlers)
})
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

describe('highlights', () => {
  it('show at once, are saved, and keep their key', async () => {
    const { store, view } = await open()
    const [key] = store.addHighlights([draft(1)], 'green')
    expect(view().highlights).toMatchObject([{ key, color: 'green', unsaved: false }])
    await settle()
    expect(view().highlights).toMatchObject([{ key, color: 'green', is_public: false }])
    expect(backend.data.highlights).toMatchObject([{ quote: 'kutipan 1', color: 'green' }])
    expect(store.outbox.snapshot()).toEqual({})
    expect(notices).toEqual([])
  })

  it('take changes that were made before the server answered', async () => {
    const { store, view } = await open()
    const [key] = store.addHighlights([draft(1)], 'yellow')
    await Promise.resolve()
    store.setColor(key, 'red')
    await store.saveNote({ kind: 'highlight', key }, 'catatan', false)
    await settle()
    expect(backend.data.highlights).toMatchObject([{ color: 'red', note: { body: 'catatan' } }])
    expect(view().highlights).toMatchObject([{ key, color: 'red', note: { body: 'catatan' } }])
  })

  it('only change colour when the same words are marked again', async () => {
    const { store } = await open()
    store.addHighlights([draft(1)], 'yellow')
    await settle()
    const again = { ...draft(1), rects: [[0.1004, 0.0102, 0.4998, 0.02]] as [[number, number, number, number]] }
    store.addHighlights([again], 'blue')
    await settle()
    expect(backend.data.highlights).toMatchObject([{ color: 'blue' }])
  })

  it('stay on the page as unsaved when some of a selection fail, and can be sent again', async () => {
    const { store, view } = await open()
    backend.failWhen((request, body) => request.method === 'POST' && body?.page === 2)
    store.addHighlights([draft(1), draft(2), draft(3)], 'yellow')
    await settle()
    expect(view().highlights.map(({ page, unsaved }) => [page, unsaved])).toEqual([
      [1, false],
      [2, true],
      [3, false],
    ])
    expect(lastNotice()).toMatchObject({ tone: 'error', action: { label: 'Coba lagi' } })
    backend.failWhen(null)
    lastNotice().action!.run()
    await settle()
    expect(backend.data.highlights.map(({ page }) => page).sort()).toEqual([1, 2, 3])
    expect(view().highlights.some(({ unsaved }) => unsaved)).toBe(false)
  })

  it('survive closing the tab without a connection', async () => {
    const first = await open()
    backend.failWhen((request) => request.method === 'POST')
    first.store.addHighlights([draft(1)], 'yellow')
    await settle()
    backend.failWhen(null)
    const second = await open()
    expect(second.view().highlights).toMatchObject([{ quote: 'kutipan 1' }])
    await second.store.retryUnsaved(true)
    expect(backend.data.highlights).toHaveLength(1)
    // Never sent for somebody else on the same browser.
    expect((await open(2)).store.outbox.snapshot()).toEqual({})
  })

  it('are not made twice when only the answer got lost', async () => {
    const { store, view } = await open()
    backend.loseAnswers(true)
    store.addHighlights([draft(1)], 'yellow')
    await settle()
    expect(view().highlights).toMatchObject([{ unsaved: true }])
    backend.loseAnswers(false)
    await store.retryUnsaved()
    expect(backend.data.highlights).toHaveLength(1)
    expect(view().highlights).toMatchObject([{ unsaved: false }])
  })

  it('go away with a reason when the server refuses them', async () => {
    const { store, view } = await open()
    backend.failWhen((request) => request.method === 'POST', 422)
    store.addHighlights([draft(1)], 'yellow')
    await settle()
    expect(view().highlights).toEqual([])
    expect(lastNotice().tone).toBe('error')
    expect(lastNotice().action).toBeUndefined()
  })

  it('go back to the colour of the server when a change fails', async () => {
    const { store, view } = await open()
    const [key] = store.addHighlights([draft(1)], 'yellow')
    await settle()
    backend.failWhen((request) => request.method === 'PATCH')
    store.setColor(key, 'red')
    store.setColor(key, 'blue')
    expect(view().highlights[0].color).toBe('blue')
    await settle()
    expect(view().highlights[0].color).toBe('yellow')
    backend.failWhen(null)
    lastNotice().action!.run()
    await settle()
    expect(backend.data.highlights[0].color).toBe('blue')
  })

  it('disappear when another device deleted them', async () => {
    const { store, view } = await open()
    const [key] = store.addHighlights([draft(1)], 'yellow')
    await settle()
    backend.data.highlights = []
    store.setHighlightPublic(key, true)
    await settle()
    expect(view().highlights).toEqual([])
    expect(lastNotice().text).toMatch('dihapus di perangkat lain')
  })

  it('can be brought back with everything after deleting', async () => {
    const { store, view } = await open()
    const [key] = store.addHighlights([draft(1)], 'red')
    await store.saveNote({ kind: 'highlight', key }, 'catatan', false)
    store.setHighlightPublic(key, true)
    await settle()
    store.removeHighlight(key)
    expect(view().highlights).toEqual([])
    await settle()
    expect(backend.data.highlights).toEqual([])
    lastNotice().action!.run()
    await settle()
    expect(backend.data.highlights).toMatchObject([
      { quote: 'kutipan 1', color: 'red', is_public: true, note: { body: 'catatan' } },
    ])
    expect(store.drafts.snapshot()).toEqual({})
  })

  it('are deleted also when the server had not answered yet', async () => {
    const { store, view } = await open()
    const [key] = store.addHighlights([draft(1)], 'yellow')
    await Promise.resolve()
    store.removeHighlight(key)
    await settle()
    expect(backend.data.highlights).toEqual([])
    expect(view().highlights).toEqual([])
  })

  it('come back when deleting fails', async () => {
    const { store, view } = await open()
    const [key] = store.addHighlights([draft(1)], 'yellow')
    await settle()
    backend.failWhen((request) => request.method === 'DELETE')
    store.removeHighlight(key)
    await settle()
    expect(view().highlights).toMatchObject([{ key }])
    expect(lastNotice()).toMatchObject({ tone: 'error', action: { label: 'Coba lagi' } })
  })

  it('are not overwritten by an answer from before the change', async () => {
    const { client, store, view } = await open()
    const [key] = store.addHighlights([draft(1)], 'yellow')
    await settle()
    const loading = client.fetchQuery({ queryKey: store.queryKey, queryFn: () => store.load() })
    store.setColor(key, 'red')
    await loading
    expect(view().highlights).toMatchObject([{ key, color: 'red' }])
  })
})

describe('notes', () => {
  it('keep their text as a draft until they are saved', async () => {
    const { store } = await open()
    const target = { kind: 'page', page: 4 } as const
    store.putDraft({ target, body: 'panjang', is_public: false, page: 4 })
    backend.failWhen((request) => request.method === 'POST')
    await expect(store.saveNote(target, 'panjang', false)).rejects.toMatchObject({ status: 0 })
    expect((await open()).store.draftOf(target)?.body).toBe('panjang')
    backend.failWhen(null)
    await store.saveNote(target, 'panjang', false)
    expect(store.draftOf(target)).toBeUndefined()
    expect(backend.data.page_notes).toMatchObject([{ page: 4, body: 'panjang', is_public: false }])
  })

  it('are not made twice when only the answer got lost, also after editing', async () => {
    const { store, view } = await open()
    const target = { kind: 'page', page: 4 } as const
    backend.loseAnswers(true)
    await expect(store.saveNote(target, 'satu', false)).rejects.toMatchObject({ status: 0 })
    backend.loseAnswers(false)
    await store.saveNote(target, 'satu dua', false)
    expect(backend.data.page_notes).toMatchObject([{ body: 'satu dua' }])
    expect(view().pageNotes).toHaveLength(1)
  })

  it('of another device are loaded before they are replaced', async () => {
    const { store, view } = await open()
    const [key] = store.addHighlights([draft(1)], 'yellow')
    await settle()
    backend.addNote(backend.data.highlights[0].id, 'dari ponsel')
    const target = { kind: 'highlight', key } as const
    await expect(store.saveNote(target, 'dari laptop', false)).rejects.toMatchObject({
      code: 'duplicate',
    })
    expect(view().highlights[0].note?.body).toBe('dari ponsel')
    await store.saveNote(target, 'gabungan', false)
    expect(backend.data.highlights[0].note?.body).toBe('gabungan')
  })

  it('that another device deleted are written anew', async () => {
    const { store, view } = await open()
    await store.saveNote({ kind: 'page', page: 4 }, 'lama', false)
    const [{ id }] = view().pageNotes
    backend.data.page_notes = []
    await store.saveNote({ kind: 'note', id }, 'baru', true)
    expect(backend.data.page_notes).toMatchObject([{ page: 4, body: 'baru', is_public: true }])
    expect(view().pageNotes).toHaveLength(1)
  })

  it('tell when their highlight is gone', async () => {
    const { store, view } = await open()
    const [key] = store.addHighlights([draft(1)], 'yellow')
    await settle()
    backend.data.highlights = []
    await expect(store.saveNote({ kind: 'highlight', key }, 'x', false)).rejects.toMatchObject({
      status: 404,
    })
    expect(view().highlights).toEqual([])
  })

  it('come back after deleting, or stay as a draft without a connection', async () => {
    const { store, view } = await open()
    await store.saveNote({ kind: 'page', page: 4 }, 'isi', true)
    store.removePageNote(view().pageNotes[0].id)
    await settle()
    expect(backend.data.page_notes).toEqual([])
    backend.failWhen(() => true)
    notices.at(-1)!.action!.run()
    await settle()
    expect(store.draftOf({ kind: 'page', page: 4 })).toMatchObject({ body: 'isi', is_public: true })
    backend.failWhen(null)
    lastNotice().action!.run()
    await settle()
    expect(backend.data.page_notes).toMatchObject([{ body: 'isi', is_public: true }])
  })
})

describe('bookmarks', () => {
  it('can be switched on and off faster than the server answers', async () => {
    const { store, view } = await open()
    store.addBookmark(5)
    store.removeBookmark(5)
    store.addBookmark(5)
    store.removeBookmark(5)
    expect(view().bookmarks).toEqual([])
    await settle()
    expect(backend.data.bookmarks).toEqual([])
    store.addBookmark(5)
    store.setBookmarkLabel(5, 'penting')
    await settle()
    expect(backend.data.bookmarks).toMatchObject([{ page: 5, label: 'penting' }])
  })

  it('keep their label when deleting is undone', async () => {
    const { store } = await open()
    store.addBookmark(5, 'penting')
    await settle()
    store.removeBookmark(5)
    lastNotice().action!.run()
    await settle()
    expect(backend.data.bookmarks).toMatchObject([{ page: 5, label: 'penting' }])
  })

  it('go away when they cannot be saved', async () => {
    const { store, view } = await open()
    backend.failWhen(() => true)
    store.addBookmark(5)
    expect(view().bookmarks).toHaveLength(1)
    await settle()
    expect(view().bookmarks).toEqual([])
    expect(lastNotice()).toMatchObject({ tone: 'error', action: { label: 'Coba lagi' } })
  })
})

it('sends nothing for another account, and says nothing about it', async () => {
  const { client, store } = await open()
  client.setQueryData(currentUserQuery.queryKey, { ...USER, id: 2 })
  backend.requests.length = 0
  store.addHighlights([draft(1)], 'yellow')
  store.addBookmark(3)
  await settle()
  expect(backend.requests).toEqual([])
  expect(notices).toEqual([])
  expect(Object.values(store.outbox.snapshot())).toHaveLength(1)
})

it('leaves the login page to the session guard', async () => {
  const { store } = await open()
  server.use(
    http.all('*/api/*', () =>
      HttpResponse.json({ error: { code: 'unauthorized', message: 'x' } }, { status: 401 }),
    ),
  )
  store.addBookmark(3)
  await settle()
  expect(notices).toEqual([])
})
