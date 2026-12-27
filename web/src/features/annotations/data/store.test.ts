import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { currentUserQuery, startSession, type User } from '@/features/auth/current-user'
import { forgetWork, mayReload } from '@/lib/unsaved-work'
import { server } from '@/mocks/node'
import type { HighlightDraft } from '../engine'
import { annotationStore } from './store'
import { fakeAnnotationApi } from './fakeApi'
import type { NoteDraft, Notice } from './types'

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

/** Without `client` this is another tab: it only shares what is on the disk. */
async function open(userId = USER.id, client = createQueryClient()) {
  startSession(client, { ...USER, id: userId })
  const store = annotationStore(client, userId, BOOK)
  store.listen((notice) => notices.push(notice))
  await client.fetchQuery({ queryKey: store.queryKey, queryFn: () => store.load() })
  const view = () => store.view(client.getQueryData(store.queryKey)!, store.outbox.snapshot())
  return { client, store, view }
}
const lastNotice = () => notices.at(-1)!

const drafts = (store: { drafts: { snapshot: () => object } }) =>
  Object.values(store.drafts.snapshot()) as NoteDraft[]
const texts = () => notices.map(({ text }) => text).join(' | ')

/** jsdom has no Web Locks. */
const held = new Map<string, Promise<unknown>>()
const locks = {
  request(name: string, run: () => Promise<unknown>) {
    const before = held.get(name)
    // Not in the same instant: the next one may be another process.
    const turn = before?.then(() => new Promise((resolve) => setTimeout(resolve, 2)))
    const result = (turn ?? Promise.resolve()).then(run)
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
    expect(drafts(store)).toMatchObject([{ page: 4, body: 'isi', is_public: true }])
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

/** The change arrives, the answer does not. */
const isWrite = (method: string) => (request: Request) => request.method === method

describe('who can see it', () => {
  const add = async (isPublic = false) => {
    const tab = await open()
    const [key] = tab.store.addHighlights([draft(1)], 'yellow')
    await settle()
    if (isPublic) {
      tab.store.setHighlightPublic(key, true)
      await settle()
    }
    return { ...tab, key }
  }

  it('is public when only the answer got lost', async () => {
    const { store, view, key } = await add()
    backend.loseAnswers(true)
    store.setHighlightPublic(key, true)
    await settle()
    expect(backend.data.highlights[0].is_public).toBe(true)
    expect(view().highlights).toMatchObject([{ is_public: true, unsure: false }])
    expect(texts()).not.toMatch('privat')
  })

  it('is the same for a page note', async () => {
    const { store, view } = await open()
    await store.saveNote({ kind: 'page', page: 4 }, 'isi', false)
    backend.loseAnswers(true)
    store.setPageNotePublic(view().pageNotes[0].id, true)
    await settle()
    expect(view().pageNotes).toMatchObject([{ is_public: true, unsure: false }])
    expect(texts()).not.toMatch('privat')
  })

  it.each([true, false])('is uncertain while nobody can tell (to %s)', async (isPublic) => {
    const { client, store, view, key } = await add(!isPublic)
    backend.loseAnswers(true)
    backend.failWhen(isWrite('GET'))
    store.setHighlightPublic(key, isPublic)
    await settle()
    expect(view().highlights).toMatchObject([{ is_public: true, unsure: true }])
    expect(lastNotice().text).toMatch('Belum pasti')
    backend.loseAnswers(false)
    backend.failWhen(null)
    const queryFn = () => store.load()
    await client.fetchQuery({ queryKey: store.queryKey, queryFn, staleTime: 0 })
    expect(view().highlights).toMatchObject([{ is_public: isPublic, unsure: false }])
  })

  it('is not called private before the server has said so', async () => {
    const { store, view, key } = await add(true)
    const answer = backend.holdAnswers()
    store.setHighlightPublic(key, false)
    await settle()
    expect(view().highlights).toMatchObject([{ is_public: true, unsure: true }])
    answer()
    await settle()
    expect(view().highlights).toMatchObject([{ is_public: false, unsure: false }])
  })

  it('stays public when a restored highlight cannot be made private', async () => {
    const { store, view, key } = await add(true)
    store.removeHighlight(key)
    await settle()
    const answer = backend.holdAnswers()
    lastNotice().action!.run()
    await settle()
    const again = view().highlights[0].key
    store.setHighlightPublic(again, false)
    expect(view().highlights).toMatchObject([{ is_public: true, unsure: true }])
    backend.failWhen(isWrite('PATCH'))
    answer()
    await settle()
    await settle()
    expect(backend.data.highlights[0].is_public).toBe(true)
    expect(view().highlights).toMatchObject([{ key: again, is_public: true, unsure: false }])
    expect(lastNotice().text).toMatch('masih publik')
  })
})

describe('drafts', () => {
  const type = (store: Awaited<ReturnType<typeof open>>['store'], target: NoteDraft['target'], body: string) =>
    store.putDraft({ target, body, is_public: false, page: 4 })

  it('keep what was typed while saving, for the same note', async () => {
    const { store } = await open()
    const target = store.newPageNote(4)
    type(store, target, 'satu')
    const answer = backend.holdAnswers()
    const saving = store.saveNote(target, 'satu', false)
    await settle()
    // Closed and opened again meanwhile.
    expect(store.newPageNote(4)).toEqual(target)
    type(store, target, 'satu dua')
    answer()
    await saving
    expect(store.draftOf(target)?.body).toBe('satu dua')
    await store.saveNote(target, 'satu dua', false)
    expect(backend.data.page_notes).toMatchObject([{ body: 'satu dua' }])
    expect(drafts(store)).toEqual([])
  })

  it('do not replace each other: two tabs on one page', async () => {
    const [one, two] = [(await open()).store, (await open()).store]
    const [first, second] = [one.newPageNote(4), two.newPageNote(4)]
    type(one, first, 'dari tab satu')
    type(two, second, 'dari tab dua')
    await one.saveNote(first, 'dari tab satu', false)
    // As after a reload.
    expect(drafts((await open()).store).map(({ body }) => body)).toEqual(['dari tab dua'])
    await two.saveNote(second, 'dari tab dua', false)
    expect(backend.data.page_notes.map(({ body }) => body)).toEqual(['dari tab satu', 'dari tab dua'])
  })

  it('do not replace each other: two highlights that are gone', async () => {
    const first = await open()
    const keys = first.store.addHighlights([draft(1, 4), draft(2, 4)], 'yellow')
    await settle()
    keys.forEach((key, i) => type(first.store, { kind: 'highlight', key }, `draf ${i}`))
    backend.data.highlights = []
    const { store } = await open()
    for (const one of drafts(store)) {
      const target = store.reopenDraft(one)
      expect(target).toMatchObject({ kind: 'page', page: 4 })
      expect(store.draftOf(target)?.body).toBe(one.body)
    }
    expect(drafts(store).map(({ body }) => body)).toEqual(['draf 0', 'draf 1'])
  })

  it('find their highlight again after a reload', async () => {
    const first = await open()
    const [key] = first.store.addHighlights([draft(1, 4)], 'yellow')
    type(first.store, { kind: 'highlight', key }, 'isi')
    await settle()
    const { store, view } = await open()
    const target = store.reopenDraft(drafts(store)[0])
    expect(target).toEqual({ kind: 'highlight', key: view().highlights[0].key })
    expect(drafts(store)).toHaveLength(1)
  })

  it('are recognised as saved after a reload when only the answer got lost', async () => {
    const first = await open()
    const target = first.store.newPageNote(4)
    type(first.store, target, 'sekali saja')
    backend.loseAnswers(true)
    await expect(first.store.saveNote(target, 'sekali saja', false)).rejects.toBeTruthy()
    backend.loseAnswers(false)
    backend.data.page_notes[0].body = 'sekali saja'
    const { store, view } = await open()
    expect(drafts(store)).toEqual([])
    expect(view().pageNotes).toHaveLength(1)
    // Also if the sheet is still open somewhere and saved again.
    await store.saveNote(target, 'sekali saja, lalu diubah', false)
    expect(backend.data.page_notes).toMatchObject([{ body: 'sekali saja, lalu diubah' }])
  })

  it('of a highlight change its own note after a lost answer', async () => {
    const { store, view } = await open()
    const [key] = store.addHighlights([draft(1)], 'yellow')
    await settle()
    backend.loseAnswers(true)
    const target = { kind: 'highlight', key } as const
    await expect(store.saveNote(target, 'satu', false)).rejects.toMatchObject({ status: 0 })
    backend.loseAnswers(false)
    await store.saveNote(target, 'satu dua', false)
    expect(view().highlights[0].note?.body).toBe('satu dua')
  })

  it('say when they are only in memory', async () => {
    const { store } = await open()
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    const target = store.newPageNote(4)
    expect(type(store, target, 'isi')).toBe(false)
    expect(store.draftOf(target)?.body).toBe('isi')
    full.mockRestore()
    expect(type(store, target, 'isi lagi')).toBe(true)
  })
})

it('forgets what is only in memory when its user leaves, not when the same one returns', async () => {
  const { client, store } = await open()
  const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError')
  })
  const target = store.newPageNote(4)
  store.putDraft({ target, body: 'rahasia', is_public: false, page: 4 })
  full.mockRestore()
  forgetWork(USER.id)
  expect(mayReload(client)).toBe(false)
  expect(drafts(store)).toHaveLength(1)
  forgetWork(2)
  expect(mayReload(client)).toBe(true)
  expect(drafts(store)).toEqual([])
})

describe('unsent highlights', () => {
  const offline = async () => {
    const tab = await open()
    backend.failWhen(isWrite('POST'))
    tab.store.addHighlights([draft(1)], 'yellow')
    await settle()
    backend.failWhen(null)
    return tab
  }

  it('are sent once when two tabs get the connection back', async () => {
    const [one, two] = [await offline(), await open()]
    await Promise.all([one.store.retryUnsaved(true), two.store.retryUnsaved(true)])
    expect(backend.data.highlights).toHaveLength(1)
    expect(one.view().highlights).toHaveLength(1)
    expect(two.view().highlights).toHaveLength(1)
  })

  it('are sent once when the reader opens again while they are on their way', async () => {
    const first = await open()
    const answer = backend.holdAnswers(true)
    first.store.addHighlights([draft(1)], 'yellow')
    await settle()
    const store = annotationStore(first.client, USER.id, BOOK)
    const retry = store.retryUnsaved(true)
    await settle()
    answer()
    await retry
    await settle()
    expect(backend.data.highlights).toHaveLength(1)
    expect(first.view().highlights).toHaveLength(1)
  })

  it('never disappear without a word, also when nobody asked for sending them', async () => {
    const { store, view } = await offline()
    backend.failWhen(isWrite('POST'), 422)
    await store.retryUnsaved(true)
    expect(view().highlights).toEqual([])
    expect(lastNotice()).toMatchObject({ tone: 'error' })
    expect(lastNotice().text).toMatch('tidak bisa disimpan')
  })
})

describe('undoing a deletion', () => {
  const withNote = async () => {
    const tab = await open()
    const [key] = tab.store.addHighlights([draft(1)], 'red')
    await tab.store.saveNote({ kind: 'highlight', key }, 'penting', false)
    await settle()
    return { ...tab, key }
  }
  const restored = [{ quote: 'kutipan 1', color: 'red', note: { body: 'penting' } }]

  it('works when the answer to the deletion got lost', async () => {
    const { store, view, key } = await withNote()
    backend.loseAnswers(true)
    store.removeHighlight(key)
    await settle()
    backend.loseAnswers(false)
    expect(view().highlights).toEqual([]) // the server has said that it is gone
    expect(lastNotice().action?.label).toBe('Urungkan')
    lastNotice().action!.run()
    await settle()
    expect(backend.data.highlights).toMatchObject(restored)
    expect(view().highlights).toMatchObject(restored)
    expect(drafts(store)).toEqual([])
  })

  it('shows at once, and survives closing the tab before the server has answered', async () => {
    const { store, view, key } = await withNote()
    backend.holdAnswers()
    store.removeHighlight(key)
    await settle()
    lastNotice().action!.run()
    expect(view().highlights).toMatchObject([{ quote: 'kutipan 1', restoring: true }])
    expect(backend.data.highlights).toEqual([])
    await settle()
    held.clear() // the browser releases the locks of a closed tab
    backend.failWhen(null)
    server.resetHandlers()
    const now = fakeAnnotationApi(BOOK)
    server.use(...now.handlers)
    const next = await open()
    await next.store.retryUnsaved(true)
    expect(now.data.highlights).toMatchObject(restored)
    expect(next.view().highlights).toMatchObject(restored)
    expect(drafts(next.store)).toEqual([])
  })

  it('keeps the one that is there when the deletion never arrived', async () => {
    const { store, view, key } = await withNote()
    const [{ id }] = backend.data.highlights
    backend.failWhen(isWrite('DELETE'))
    store.removeHighlight(key)
    lastNotice().action!.run()
    await settle()
    await settle()
    expect(backend.data.highlights).toMatchObject([{ id, note: { body: 'penting' } }])
    expect(view().highlights).toMatchObject(restored)
    expect(notices.some(({ tone }) => tone === 'error')).toBe(false)
  })

  it('is finished later without a connection', async () => {
    const { store, view, key } = await withNote()
    store.removeHighlight(key)
    await settle()
    backend.failWhen(() => true)
    lastNotice().action!.run()
    await settle()
    expect(view().highlights).toMatchObject([{ quote: 'kutipan 1', unsaved: true }])
    expect(drafts(store)).toMatchObject([{ body: 'penting' }])
    backend.failWhen(null)
    await store.retryUnsaved(true)
    expect(backend.data.highlights).toMatchObject(restored)
    expect(drafts(store)).toEqual([])
  })

  it('does not make a second page note from two tabs', async () => {
    const first = await open()
    await first.store.saveNote({ kind: 'page', page: 4 }, 'isi', false)
    const second = await open()
    first.store.removePageNote(first.view().pageNotes[0].id)
    await settle()
    backend.failWhen(() => true)
    lastNotice().action!.run()
    await settle()
    backend.failWhen(null)
    second.store.drafts.get('') // reads the disk, as the event of the browser makes it do
    expect(drafts(second.store)).toHaveLength(1)
    // Both tabs hear that the connection is back.
    await Promise.all([first.store.retryUnsaved(true), second.store.retryUnsaved(true)])
    expect(backend.data.page_notes).toMatchObject([{ body: 'isi' }])
    expect(drafts(first.store)).toEqual([])
  })

  it.each(['one tab', 'two tabs'])(
    'does not make a second page note when the answer got lost: %s',
    async (tabs) => {
      const { store, view } = await open()
      await store.saveNote({ kind: 'page', page: 4 }, 'isi', false)
      const next = tabs === 'one tab' ? store : (await open()).store
      store.removePageNote(view().pageNotes[0].id)
      await settle()
      server.use(
        http.post(
          '*/api/notes',
          async ({ request }) => {
            const { body, page } = (await request.json()) as { body: string; page: number }
            backend.addNote(null, body, page)
            return HttpResponse.json({}, { status: 502 })
          },
          { once: true },
        ),
      )
      lastNotice().action!.run()
      await settle()
      expect(backend.data.page_notes).toHaveLength(1)
      next.drafts.get('') // reads the disk, as the event of the browser makes it do
      expect(drafts(next)).toHaveLength(1)
      await next.retryUnsaved(true)
      expect(backend.data.page_notes).toMatchObject([{ body: 'isi' }])
      expect(drafts(next)).toEqual([])
    },
  )

  it('does not make a second page note', async () => {
    const { store, view } = await open()
    await store.saveNote({ kind: 'page', page: 4 }, 'isi', false)
    backend.failWhen(isWrite('DELETE'))
    store.removePageNote(view().pageNotes[0].id)
    lastNotice().action!.run()
    await settle()
    expect(backend.data.page_notes).toMatchObject([{ body: 'isi' }])
    expect(view().pageNotes).toHaveLength(1)
  })
})
