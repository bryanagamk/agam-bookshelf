import { onlineManager } from '@tanstack/react-query'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { startSession, type User } from '@/features/auth/current-user'
import { server } from '@/mocks/node'
import type { HighlightDraft } from '../engine'
import { fakeAnnotationApi } from './fakeApi'
import { annotationStore } from './store'
import type { NoteTarget, Notice } from './types'

/**
 * What must hold when the user has a second device, and others read the same book: the phone, which
 * loses its connection all the time, is the store; the laptop changes what the server has.
 */
const BOOK = 7
const USER = { id: 1, display_name: 'Uji' } as User
const words = (n: number): HighlightDraft => ({
  page: n,
  quote: `kutipan ${n}`,
  rects: [[0.1, n / 100, 0.5, 0.02]],
})
const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms))
const backend = fakeAnnotationApi(BOOK)
let notices: Notice[]

async function open() {
  const client = createQueryClient()
  client.setDefaultOptions({
    queries: { ...client.getDefaultOptions().queries, retryDelay: 0 },
  })
  startSession(client, USER)
  const store = annotationStore(client, USER.id, BOOK)
  store.listen((notice) => notices.push(notice))
  const reload = () =>
    client.fetchQuery({
      queryKey: store.queryKey,
      queryFn: () => store.load(),
      staleTime: 0,
    })
  await reload()
  const view = () => store.view(client.getQueryData(store.queryKey)!, store.outbox.snapshot())
  return { store, view, reload }
}
type Tab = Awaited<ReturnType<typeof open>>

const waiting = () =>
  Object.keys(localStorage).filter((key) => /^agam\.reader\.(highlights|notes|changes)/.test(key))
const lose = () => {
  onlineManager.setOnline(false)
  backend.failWhen(() => true)
}
const reconnect = () => {
  onlineManager.setOnline(true)
  backend.failWhen(null)
}

/** What the laptop makes. */
const laptop = {
  highlight(n: number, note?: string, isPublic = false) {
    const item = {
      ...words(n),
      id: backend.newId(),
      book_id: BOOK,
      color: 'blue',
      note: null,
    }
    backend.data.highlights.push({ ...item, is_public: isPublic } as never)
    if (note) backend.addNote(item.id, note)
    return item.id
  },
  bookmark(page: number, label: string) {
    const id = backend.newId()
    backend.data.bookmarks.push({
      id,
      book_id: BOOK,
      page,
      label,
      created_at: '',
    })
    return id
  },
}

/** What other accounts can read of this one. */
const seenByOthers = () =>
  JSON.stringify([
    backend.data.highlights.filter(({ is_public }) => is_public),
    backend.data.page_notes.filter(({ is_public }) => is_public),
  ])
const everything = () => JSON.stringify(backend.data)
const EMPTY = 'Dihapus sebelum terkirim'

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

/** Every text that is sent, in order. */
let sent: string[]
beforeAll(() => {
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: locks,
  })
  server.listen({ onUnhandledRequest: 'error' })
})
beforeEach(() => {
  localStorage.clear()
  notices = []
  sent = []
  backend.reset()
  backend.onRequest = (_, body) => void (body && sent.push(JSON.stringify(body)))
  server.use(...backend.handlers)
})
afterEach(() => {
  onlineManager.setOnline(true)
  vi.restoreAllMocks()
  server.resetHandlers()
})
afterAll(() => server.close())

describe('what another device has made', () => {
  it.each(['', 'dari laptop'])(
    'a bookmark (label "%s") stays when ours could not be saved',
    async (label) => {
      const { store } = await open()
      const arrive = backend.delayNext('/api/bookmarks')
      store.addBookmark(5)
      await settle()
      expect(notices).toMatchObject([{ text: expect.stringMatching(/^Bookmark gagal/) as string }])
      const id = laptop.bookmark(5, label)
      const next = await open()
      await next.store.retryUnsaved(true)
      arrive()
      expect(backend.data.bookmarks).toMatchObject([{ id, label }])
      expect(next.view().bookmarks).toMatchObject([{ label }])
      expect(waiting()).toEqual([])
    },
  )

  it('a bookmark stays when ours is refused for a while, and is found then', async () => {
    const { store } = await open()
    const id = laptop.bookmark(5, 'dari laptop')
    backend.failWhen(() => true, 502)
    store.addBookmark(5)
    await settle()
    backend.failWhen(null)
    const next = await open()
    await next.store.retryUnsaved(true)
    expect(backend.data.bookmarks).toMatchObject([{ id, label: 'dari laptop' }])
  })

  it('its label stays when ours arrives, before or after we ask', async () => {
    const { store } = await open()
    const id = laptop.bookmark(5, 'dari laptop')
    store.addBookmark(5) // not known here
    await settle()
    expect(backend.data.bookmarks).toMatchObject([{ id, label: 'dari laptop' }])
    lose()
    store.addBookmark(6, 'ponsel')
    reconnect()
    const other = laptop.bookmark(6, 'laptop')
    await store.retryUnsaved(true)
    expect(backend.data.bookmarks).toMatchObject([{ id }, { id: other, label: 'laptop' }])
    expect(notices.at(-1)?.text).toMatch(/“laptop”.*“ponsel”/)
  })

  it('its label stays when the bookmark is deleted here by someone who has not seen it', async () => {
    const { store } = await open()
    const id = laptop.bookmark(5, 'dari laptop')
    backend.failWhen(({ method }) => method === 'POST')
    store.addBookmark(5)
    await settle()
    backend.failWhen(null)
    store.removeBookmark(5)
    await settle()
    await store.retryUnsaved(true)
    expect(backend.data.bookmarks).toMatchObject([{ id, label: 'dari laptop' }])
    expect(waiting()).toEqual([])
  })

  it('a highlight of the same words stays, with its note, when ours is discarded', async () => {
    const tab = await open()
    lose()
    tab.store.addHighlights([words(1)], 'yellow')
    reconnect()
    const arrive = backend.delayNext('/api/highlights')
    await tab.store.retryUnsaved(true)
    const id = laptop.highlight(1, 'catatan laptop', true)
    const next = await open()
    next.store.removeHighlight(next.view().highlights[0].key)
    await settle()
    arrive()
    expect(backend.data.highlights).toMatchObject([{ id, note: { body: 'catatan laptop' } }])
    expect(next.view().highlights).toMatchObject([{ note: { body: 'catatan laptop' } }])
    expect(waiting()).toEqual([])
  })

  it('a highlight of the same words with a note is still shown while ours is being deleted', async () => {
    const tab = await open()
    laptop.highlight(1, 'catatan laptop')
    backend.loseAnswers(true)
    const [key] = tab.store.addHighlights([words(1)], 'yellow')
    await settle()
    backend.loseAnswers(false)
    backend.failWhen(({ method }) => method === 'POST')
    tab.store.removeHighlight(key)
    await settle()
    const next = await open()
    expect(next.view().highlights).toMatchObject([{ note: { body: 'catatan laptop' } }])
    backend.failWhen(null)
    await next.store.retryUnsaved(true)
    expect(backend.data.highlights).toMatchObject([{ note: { body: 'catatan laptop' } }])
    expect(backend.data.highlights).toHaveLength(1)
  })

  it('the same words are marked once, also when a deletion got lost', async () => {
    const tab = await open()
    lose()
    tab.store.addHighlights([words(1)], 'blue')
    reconnect()
    const arrive = backend.delayNext('/api/highlights')
    await tab.store.retryUnsaved(true)
    const id = laptop.highlight(1, 'catatan laptop', true)
    backend.failWhen(({ method }) => method === 'DELETE')
    await tab.store.retryUnsaved(true)
    expect(seenByOthers()).not.toContain(EMPTY)
    expect(tab.view().highlights).toHaveLength(1)
    backend.failWhen(null)
    const next = await open()
    expect(next.view().highlights).toHaveLength(1)
    await next.store.retryUnsaved(true)
    arrive()
    expect(backend.data.highlights).toMatchObject([{ id, is_public: true }])
    expect(backend.data.highlights).toHaveLength(1)
    expect(waiting()).toEqual([])
  })

  it('a page note with the same text stays when ours is discarded', async () => {
    const tab = await open()
    lose()
    const target = tab.store.newPageNote(4)
    await tab.store.saveNote(target, 'sama', false)
    reconnect()
    const arrive = backend.delayNext('/api/notes')
    await tab.store.retryUnsaved(true)
    const { id } = backend.addNote(null, 'sama', 4, true)
    const next = await open()
    next.store.removeWaitingNote(next.view().pageNotes[0].target!)
    await settle()
    arrive()
    expect(backend.data.page_notes).toMatchObject([{ id, body: 'sama', is_public: true }])
    expect(waiting()).toEqual([])
  })
})

describe('after a bookmark could not be saved', () => {
  /** Ours has failed, and there is one of the laptop, which this device has loaded. */
  async function failed(label: string, ours = '') {
    const tab = await open()
    backend.failWhen(({ method }) => method !== 'GET')
    tab.store.addBookmark(5, ours)
    await settle()
    const again = notices.at(-1)!.action!.run
    const id = laptop.bookmark(5, label)
    await tab.reload()
    return { ...tab, id, again }
  }

  it.each(['', 'dari laptop'])('one of the laptop (label "%s") is shown at once', async (label) => {
    const { store, view, id } = await failed(label, 'ponsel')
    expect(view().bookmarks).toMatchObject([{ id, label }])
    backend.failWhen(null)
    await store.retryUnsaved(true)
    expect(view().bookmarks).toMatchObject([{ id, label }])
    expect(backend.data.bookmarks).toMatchObject([{ id, label }])
    expect(waiting()).toEqual([])
  })

  it.each(['', 'dari laptop'])('that one (label "%s") can be deleted', async (label) => {
    const { store, view } = await failed(label)
    store.removeBookmark(5)
    expect(view().bookmarks).toEqual([])
    backend.failWhen(null)
    await store.retryUnsaved(true)
    expect(backend.data.bookmarks).toEqual([])
    expect(waiting()).toEqual([])
  })

  it('that one can get another label', async () => {
    const { store, id } = await failed('dari laptop')
    store.setBookmarkLabel(5, 'ponsel')
    backend.failWhen(null)
    await store.retryUnsaved(true)
    expect(backend.data.bookmarks).toMatchObject([{ id, label: 'ponsel' }])
    expect(waiting()).toEqual([])
  })

  it('trying again leaves its label, and says so, or gives it ours if it has none', async () => {
    for (const [label, expected] of [['dari laptop', 'dari laptop'], ['', 'ponsel']]) {
      const { again, id } = await failed(label, 'ponsel')
      backend.failWhen(null)
      notices = []
      again()
      await settle()
      expect(backend.data.bookmarks).toMatchObject([{ id, label: expected }])
      expect(notices.map(({ text }) => text).join()).toMatch(label ? /“dari laptop”.*“ponsel”/ : /^$/)
      expect(waiting()).toEqual([])
      backend.data.bookmarks = []
    }
  })

  it('trying again makes ours when that one is gone by now', async () => {
    const { again } = await failed('dari laptop', 'ponsel')
    backend.failWhen(null)
    backend.data.bookmarks = []
    again()
    await settle()
    expect(backend.data.bookmarks).toMatchObject([{ page: 5, label: 'ponsel' }])
  })

  it('trying again does not take away the label that it was given since', async () => {
    const { store, again, id } = await failed('dari laptop')
    store.setBookmarkLabel(5, 'baru')
    again()
    backend.failWhen(null)
    await store.retryUnsaved(true)
    expect(backend.data.bookmarks).toMatchObject([{ id, label: 'baru' }])
    expect(waiting()).toEqual([])
  })

  it('trying again does not take away the label that ours was given since', async () => {
    const { store } = await open()
    backend.failWhen(({ method }) => method !== 'GET')
    store.addBookmark(5)
    await settle()
    const again = notices.at(-1)!.action!.run
    store.addBookmark(5)
    store.setBookmarkLabel(5, 'baru')
    again()
    backend.failWhen(null)
    await store.retryUnsaved(true)
    expect(backend.data.bookmarks).toMatchObject([{ page: 5, label: 'baru' }])
    expect(waiting()).toEqual([])
  })

  it.each([false, true])('another label for that one does not bring it back when it is gone (tried to withdraw ours: %s)', async (isTried) => {
    const tab = await open()
    const arrive = backend.delayNext('/api/bookmarks')
    tab.store.addBookmark(5)
    await settle()
    laptop.bookmark(5, 'dari laptop')
    await tab.reload()
    if (isTried) {
      backend.failWhen(({ method }) => method === 'POST')
      await tab.store.retryUnsaved(true)
    }
    lose()
    tab.store.setBookmarkLabel(5, 'ponsel')
    backend.data.bookmarks = []
    reconnect()
    await tab.store.retryUnsaved(true)
    expect(notices.at(-1)?.text).toMatch(/Bookmark halaman 5.*sudah dihapus di perangkat lain/)
    arrive()
    expect(backend.data.bookmarks).toEqual([])
    expect(tab.view().bookmarks).toEqual([])
    expect(waiting()).toEqual([])
  })
})

describe('a draft that is thrown away', () => {
  /** Saved without an answer, and typed on. */
  async function typedOn({ store, reload }: Tab, isPublic: boolean) {
    const target = store.newPageNote(4)
    const write = (body: string) => store.putDraft({ target, body, is_public: isPublic, page: 4 })
    write('penting')
    const arrive = backend.delayNext('/api/notes')
    await expect(store.saveNote(target, 'penting', isPublic)).rejects.toMatchObject({ status: 0 })
    write('penting, dan lagi')
    return { arrive, target, reload }
  }

  it.each([
    [false, 'the server knows keys'],
    [true, 'the server knows keys'],
    [false, 'an older server'],
  ])('leaves the note that is shown next to it (public: %s; %s)', async (isPublic, kind) => {
    if (kind === 'an older server') backend.ignoreKeys()
    const tab = await open()
    const { arrive, target, reload } = await typedOn(tab, isPublic)
    arrive()
    await reload()
    expect(tab.view().pageNotes).toMatchObject([{ body: 'penting', is_public: isPublic }])
    tab.store.dropDraft(target)
    expect(tab.view().pageNotes).toMatchObject([{ body: 'penting' }])
    await settle()
    expect(backend.data.page_notes).toMatchObject([{ body: 'penting', is_public: isPublic }])
    expect(tab.view().pageNotes).toMatchObject([{ body: 'penting' }])
    expect(waiting()).toEqual([])
  })

  it('leaves both when the laptop has written the same', async () => {
    const tab = await open()
    const { arrive, target, reload } = await typedOn(tab, false)
    backend.addNote(null, 'penting', 4)
    arrive()
    await reload()
    expect(tab.view().pageNotes).toHaveLength(2)
    tab.store.dropDraft(target)
    await settle()
    expect(backend.data.page_notes).toHaveLength(2)
  })

  it('does not come back when only the one of the laptop is shown', async () => {
    const tab = await open()
    const { arrive, target, reload } = await typedOn(tab, true)
    const { id } = backend.addNote(null, 'penting', 4)
    await reload()
    tab.store.dropDraft(target)
    await settle()
    arrive()
    expect(backend.data.page_notes).toMatchObject([{ id }])
    expect(backend.data.page_notes).toHaveLength(1)
  })
})

describe('page notes with the same text', () => {
  const [one, two] = ['x1', 'x2'].map((draft): NoteTarget => ({ kind: 'page', page: 4, draft }))
  const fail = async ({ store }: Tab, target: NoteTarget, body: string) => {
    store.putDraft({ target, body, is_public: false, page: 4 })
    const arrive = backend.delayNext('/api/notes')
    await expect(store.saveNote(target, body, false)).rejects.toMatchObject({ status: 0 })
    return arrive
  }
  const texts = () => backend.data.page_notes.map(({ body }) => body)

  it('are not taken for each other while neither is confirmed', async () => {
    const tab = await open()
    await fail(tab, one, 'sama')
    const arrive = await fail(tab, two, 'sama')
    arrive()
    await tab.reload()
    for (const target of [one, two])
      if (tab.store.draftOf(target)) await tab.store.saveNote(target, 'sama', false)
    expect(texts()).toEqual(['sama', 'sama'])
    expect(waiting()).toEqual([])
  })

  it('are not taken for each other after one was saved', async () => {
    const tab = await open()
    await fail(tab, one, 'sama')
    await tab.store.saveNote(two, 'sama', false)
    await tab.reload()
    expect(tab.store.draftOf(one)).toMatchObject({ body: 'sama' })
    await tab.store.saveNote(one, 'sama', false)
    expect(texts()).toEqual(['sama', 'sama'])
  })

  it('are not taken for each other after one was recognised', async () => {
    const tab = await open()
    await fail(tab, one, 'lain')
    const arrive = await fail(tab, two, 'sama')
    arrive()
    await tab.reload()
    expect(tab.store.draftOf(two)).toBeUndefined()
    await fail(tab, one, 'sama')
    await tab.reload()
    expect(tab.store.draftOf(one)).toMatchObject({ body: 'sama' })
    await tab.store.saveNote(one, 'sama', false)
    expect(texts()).toEqual(['sama', 'sama'])
  })
})

describe('a highlight whose key was used up because the laptop had marked the same words', () => {
  it.each([false, true])('is still made after the laptop has deleted its own (note: %s)', async (hasNote) => {
    const { store } = await open()
    backend.delayNext('/api/highlights')
    const [key] = store.addHighlights([words(1)], 'red')
    await settle()
    if (hasNote) store.putDraft({ target: { kind: 'highlight', key }, body: 'teks', is_public: false, page: 1 })
    const id = laptop.highlight(1)
    // The empty one is made, but its answer is lost, and then the app is closed.
    let isLost = false
    backend.onRequest = (_, body) => {
      if (!JSON.stringify(body).includes(EMPTY)) return
      isLost = true
      backend.loseAnswers(true)
    }
    backend.failWhen(({ method }) => isLost && method === 'GET')
    await store.retryUnsaved(true)
    expect(everything()).toContain(EMPTY)
    backend.onRequest = () => {}
    backend.loseAnswers(false)
    backend.failWhen(null)
    backend.data.highlights = backend.data.highlights.filter((other) => other.id !== id)
    notices = []
    const next = await open()
    await settle()
    expect(everything()).not.toContain(EMPTY)
    await next.store.retryUnsaved(true)
    expect(backend.data.highlights).toMatchObject([{ quote: 'kutipan 1', color: 'red' }])
    expect(next.view().highlights).toHaveLength(1)
    expect(notices).toEqual([])
  })
})

describe('a highlight that did arrive, although the answer was lost', () => {
  it.each([false, true])('stays deleted when the laptop deletes it (public: %s)', async (isPublic) => {
    const { store, reload } = await open()
    backend.delayNext('/api/highlights')
    const [key] = store.addHighlights([words(1)], 'red')
    await settle()
    store.setHighlightPublic(key, isPublic)
    const arrive = backend.delayNext('/api/highlights')
    await store.retryUnsaved(true)
    arrive()
    expect(backend.data.highlights).toMatchObject([{ is_public: isPublic }])
    // The next try finds it, but the connection breaks once more.
    let isTried = false
    backend.failWhen((_, body) => (isTried ||= JSON.stringify(body).includes(EMPTY)))
    await store.retryUnsaved(true)
    expect(isTried).toBe(true)
    backend.data.highlights = []
    backend.failWhen(null)
    await reload()
    await store.retryUnsaved(true)
    expect(backend.data.highlights).toEqual([])
    expect(notices.at(-1)?.text).toMatch(/sudah dihapus di perangkat lain/)
    expect(waiting()).toEqual([])
  })

  it('can be deleted after its key was withdrawn for the one of the laptop', async () => {
    const { store, view, reload } = await open()
    backend.delayNext('/api/highlights')
    store.addHighlights([words(1)], 'red')
    await settle()
    const id = laptop.highlight(1)
    let isLost = false
    backend.onRequest = (_, body) => {
      if (!JSON.stringify(body).includes(EMPTY)) return
      isLost = true
      backend.loseAnswers(true)
    }
    backend.failWhen(({ method }) => isLost && method === 'GET')
    await store.retryUnsaved(true)
    expect(isLost).toBe(true)
    backend.onRequest = () => {}
    backend.loseAnswers(false)
    backend.failWhen(null)
    backend.data.highlights = backend.data.highlights.filter((other) => other.id !== id)
    await reload()
    notices = []
    store.removeHighlight(view().highlights[0].key)
    await settle()
    await store.retryUnsaved(true)
    expect(notices.filter(({ tone }) => tone === 'error')).toEqual([])
    backend.arriveAll()
    expect(backend.data).toMatchObject({ highlights: [], page_notes: [] })
    expect(waiting()).toEqual([])
  })
})

it.each([false, true])(
  'a highlight whose key an older version of the app used up is still made (the laptop has it too: %s)',
  async (hasTwin) => {
    const { store } = await open()
    backend.failWhen(({ method }) => method === 'POST')
    store.addHighlights([words(1)], 'red')
    await settle()
    const [{ idem }] = Object.values(store.outbox.snapshot())
    await backend.receive(
      new Request('http://localhost/api/highlights', {
        method: 'POST',
        headers: { 'Idempotency-Key': idem! },
        body: JSON.stringify({
          book_id: BOOK,
          ...{ page: 1, color: 'yellow', quote: `${EMPTY} (${idem})`, rects: [[0, 0, 0.01, 0.01]] },
          is_public: false,
        }),
      }),
    )
    expect(everything()).toContain(EMPTY)
    if (hasTwin) laptop.highlight(1)
    backend.failWhen(null)
    const next = await open()
    await settle()
    await next.store.retryUnsaved(true)
    await settle()
    expect(backend.data.highlights).toMatchObject([{ quote: 'kutipan 1' }])
    expect(everything()).not.toContain(EMPTY)
    expect(waiting()).toEqual([])
  },
)

describe('what a key turns out to stand for', () => {
  it('a bookmark of the laptop stays, although ours that failed had become the same one', async () => {
    const { store } = await open()
    const arrive = backend.delayNext('/api/bookmarks')
    store.addBookmark(5)
    await settle()
    expect(notices).toMatchObject([{ text: expect.stringMatching(/^Bookmark gagal/) as string }])
    const id = laptop.bookmark(5, '')
    arrive()
    const next = await open()
    await next.store.retryUnsaved(true)
    expect(backend.data.bookmarks).toMatchObject([{ id }])
    expect(next.view().bookmarks).toMatchObject([{ id }])
    expect(waiting()).toEqual([])
  })

  it('a labelled bookmark of the laptop stays when ours is deleted by someone who has not seen it', async () => {
    const { store } = await open()
    lose()
    store.addBookmark(5)
    onlineManager.setOnline(true)
    backend.failWhen(null)
    const arrive = backend.delayNext('/api/bookmarks')
    await store.retryUnsaved(true)
    lose()
    const id = laptop.bookmark(5, 'dari laptop')
    arrive()
    store.removeBookmark(5)
    reconnect()
    await store.retryUnsaved(true)
    expect(backend.data.bookmarks).toMatchObject([{ id, label: 'dari laptop' }])
    expect(waiting()).toEqual([])
  })

  it('a page note that the laptop has changed since stays when ours is thrown away', async () => {
    const { store } = await open()
    const target = store.newPageNote(4)
    store.putDraft({ target, body: 'dari ponsel', is_public: false, page: 4 })
    const arrive = backend.delayNext('/api/notes')
    await expect(store.saveNote(target, 'dari ponsel', false)).rejects.toMatchObject({ status: 0 })
    arrive()
    backend.data.page_notes[0].body = 'diubah di laptop'
    store.dropDraft(target)
    await settle()
    expect(backend.data.page_notes).toMatchObject([{ body: 'diubah di laptop' }])
    expect(waiting()).toEqual([])
  })

  it('a page note of the laptop with the same text stays when ours is changed', async () => {
    const { store, reload } = await open()
    const target = store.newPageNote(4)
    const write = (body: string) => store.putDraft({ target, body, is_public: false, page: 4 })
    write('sama')
    const arrive = backend.delayNext('/api/notes')
    await expect(store.saveNote(target, 'sama', false)).rejects.toMatchObject({ status: 0 })
    const { id } = backend.addNote(null, 'sama', 4, true)
    write('sama, dan lagi')
    await reload()
    await store.saveNote(target, 'sama, dan lagi', false)
    arrive()
    expect(backend.data.page_notes).toMatchObject([
      { id, body: 'sama', is_public: true },
      { body: 'sama, dan lagi', is_public: false },
    ])
    expect(backend.data.page_notes).toHaveLength(2)
    expect(waiting()).toEqual([])
  })

  it('a note that was saved again with the same text stays', async () => {
    const { store, view, reload } = await open()
    const [key] = store.addHighlights([words(1)], 'yellow')
    await settle()
    const target = { kind: 'highlight', key } as const
    const write = (body: string) => store.putDraft({ target, body, is_public: false, page: 1 })
    write('catatan')
    const arrive = backend.delayNext('/api/notes')
    await expect(store.saveNote(target, 'catatan', false)).rejects.toMatchObject({ status: 0 })
    arrive()
    write('catatan, dan lagi')
    await reload()
    write('catatan')
    await store.saveNote(target, 'catatan', false)
    await settle()
    expect(backend.data.highlights).toMatchObject([{ note: { body: 'catatan' } }])
    expect(view().highlights).toMatchObject([{ note: { body: 'catatan' } }])
    expect(waiting()).toEqual([])
  })
})

describe('a text that was thrown away', () => {
  /** Public, on the server. */
  async function publicHighlight() {
    const tab = await open()
    const [key] = tab.store.addHighlights([words(1)], 'yellow')
    await settle()
    tab.store.setHighlightPublic(key, true)
    await settle()
    return { ...tab, key, target: { kind: 'highlight', key } as const }
  }
  const DROPS: [string, (tab: Tab, target: NoteTarget & { kind: 'highlight' }) => unknown][] = [
    ['typed, and dropped', ({ store }, target) => store.dropDraft(target)],
    ['saved offline, and deleted', ({ store }, { key }) => store.removeHighlightNote(key)],
  ]
  it.each(
    DROPS.flatMap((drop) =>
      ['POST', 'DELETE', 'GET', 'all'].map((method) => [method, ...drop] as const),
    ),
  )('is not sent again, and never seen (%s fails; %s)', async (method, how, drop) => {
    const tab = await publicHighlight()
    const { store, target } = tab
    const isAuto = how.startsWith('saved')
    if (isAuto) {
      lose()
      await store.saveNote(target, 'rahasia', false)
      reconnect()
    } else store.putDraft({ target, body: 'rahasia', is_public: false, page: 1 })
    const arrive = backend.delayNext('/api/notes')
    if (isAuto) await store.retryUnsaved(true)
    else await expect(store.saveNote(target, 'rahasia', false)).rejects.toMatchObject({ status: 0 })
    backend.failWhen((request) => method === 'all' || request.method === method)
    sent = []
    drop(tab, target)
    await settle()
    // Closed before that has worked.
    if (method !== 'GET' && method !== 'all') {
      const next = await open()
      await next.store.retryUnsaved(true)
    }
    expect(waiting()).not.toEqual([])
    expect(seenByOthers()).not.toMatch(/rahasia|Dihapus/)
    backend.failWhen(null)
    const next = await open()
    await next.store.retryUnsaved(true)
    expect(sent.join()).not.toContain('rahasia')
    arrive()
    expect(everything()).not.toMatch(/rahasia|Dihapus/)
    expect(backend.data.highlights).toMatchObject([{ is_public: true, note: null }])
    expect(waiting()).toEqual([])
  })

  it('but one that is still wanted stays when its highlight is deleted without showing it', async () => {
    const { store, target } = await publicHighlight()
    store.putDraft({ target, body: 'masih ditulis', is_public: false, page: 1 })
    const arrive = backend.delayNext('/api/notes')
    await expect(store.saveNote(target, 'masih ditulis', false)).rejects.toMatchObject({ status: 0 })
    const next = await open()
    lose()
    next.store.removeHighlight(next.view().highlights[0].key)
    arrive()
    reconnect()
    const last = await open()
    await last.store.retryUnsaved(true)
    expect(backend.data.highlights).toEqual([])
    expect(Object.values(last.store.drafts.snapshot())).toMatchObject([{ body: 'masih ditulis' }])
  })

  it('while it was being saved, is not seen either', async () => {
    const { store, target } = await publicHighlight()
    store.putDraft({ target, body: 'rahasia', is_public: false, page: 1 })
    const arrive = backend.delayNext('/api/notes')
    let isFirst = true
    backend.failWhen(({ method }) => {
      if (method === 'POST' && isFirst) {
        isFirst = false
        store.dropDraft(target)
      }
      return false
    })
    await expect(store.saveNote(target, 'rahasia', false)).rejects.toMatchObject({ status: 0 })
    await settle()
    arrive()
    expect(everything()).not.toMatch(/rahasia|Dihapus/)
    expect(waiting()).toEqual([])
  })

  it('does not come back after the note of another device was changed and deleted', async () => {
    const { store, target, key, reload } = await publicHighlight()
    store.putDraft({ target, body: 'rahasia', is_public: false, page: 1 })
    const arrive = backend.delayNext('/api/notes')
    await expect(store.saveNote(target, 'rahasia', false)).rejects.toMatchObject({ status: 0 })
    backend.addNote(backend.data.highlights[0].id, 'dari laptop')
    await reload()
    store.putDraft({ target, body: 'gabungan', is_public: false, page: 1 })
    await store.saveNote(target, 'gabungan', false)
    await settle()
    expect(backend.data.highlights[0].note?.body).toBe('gabungan')
    store.removeHighlightNote(key)
    await settle()
    arrive()
    expect(everything()).not.toMatch(/rahasia|Dihapus/)
    expect(waiting()).toEqual([])
  })

  it('is still withdrawn when the server gives answers that say nothing', async () => {
    const { store, target } = await publicHighlight()
    store.putDraft({ target, body: 'rahasia', is_public: false, page: 1 })
    const arrive = backend.delayNext('/api/notes')
    await expect(store.saveNote(target, 'rahasia', false)).rejects.toMatchObject({ status: 0 })
    for (const status of [400, 403, 404, 409, 413, 422, 429, 500, 502]) {
      backend.failWhen(({ method }) => method === 'POST', status)
      if (status === 400) store.dropDraft(target)
      await store.retryUnsaved(true)
      await settle(5)
      expect(waiting(), String(status)).not.toEqual([])
    }
    backend.failWhen(null)
    await store.retryUnsaved(true)
    arrive()
    expect(everything()).not.toMatch(/rahasia|Dihapus/)
    expect(waiting()).toEqual([])
  })
})

it.each(['highlights', 'notes', 'changes'])(
  'with a full storage (%s) nothing is made twice',
  async (kind) => {
    const { store } = await open()
    // What was written offline is on the disk, but what is to be sent with it does not fit any more.
    lose()
    const [key] = store.addHighlights([words(1)], 'yellow')
    await store.saveNote({ kind: 'highlight', key }, 'catatan', false)
    await store.saveNote(store.newPageNote(4), 'halaman', false)
    store.addBookmark(5, 'penting')
    reconnect()
    const real = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      name,
      value,
    ) {
      if (name.includes(`.${kind}.`)) throw new DOMException('full', 'QuotaExceededError')
      real.call(this, name, value)
    })
    backend.loseAnswers(true)
    await store.retryUnsaved(true)
    vi.restoreAllMocks()
    backend.loseAnswers(false)
    const next = await open()
    await next.store.retryUnsaved(true)
    expect(backend.data).toMatchObject({
      highlights: [{ note: { body: 'catatan' } }],
      page_notes: [{ body: 'halaman' }],
      bookmarks: [{ label: 'penting' }],
    })
    expect([backend.data.highlights.length, backend.data.page_notes.length]).toEqual([1, 1])
    expect(waiting()).toEqual([])
  },
)

function dice(seed: number) {
  let state = seed
  return (sides: number) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0
    return (state >>> 8) % sides
  }
}

/** The user may also type without saving, and throw that away. Without it, the seeds stay the same. */
const TYPING = 18
const SAVING = 14
/** The laptop may also delete what it sees. */
const DELETING = 20
const RUNS = [
  ...Array.from({ length: 60 }, (_, index) => [index + 1, 16, SAVING] as const),
  ...Array.from({ length: 60 }, (_, index) => [index + 1, 16, TYPING] as const),
  ...Array.from({ length: 20 }, (_, index) => [index + 1001, 44, TYPING] as const),
  ...Array.from({ length: 60 }, (_, index) => [index + 1, 16, DELETING] as const),
  ...Array.from({ length: 40 }, (_, index) => [index + 1001, 44, DELETING] as const),
  // Have found something.
  [532, 44, DELETING] as const,
  ...[168, 293, 800373, 800757].map((seed) => [seed, 44, TYPING] as const),
  ...[30203, 200158, 200521, 200743, 200856, 201276].map((seed) => [seed, 44, SAVING] as const),
]
it.each(RUNS)('two devices and a reader, in any order (%i, %i steps, %i actions)', async (seed, steps, actions) => {
  const roll = dice(seed * 7919)
  const one = <T>(all: readonly T[]): T | undefined => all[roll(Math.max(all.length, 1))]
  let tab = await open()
  let count = 0
  const trace: string[] = []
  /** Texts and quotes of the phone that must be there in the end, and those that must not. */
  const wanted = new Set<string>()
  const thrown = new Set<string>()
  /** Page notes that were shown when a draft was thrown away. They stay until the user touches them. */
  const shown = new Set<number>()
  /** Of some texts only how many must stay, because it does not matter which. */
  const owed = new Map<string, number>()
  const madeOf = (target: NoteTarget) =>
    backend.madeWith('/api/notes', tab.store.draftOf(target)?.attempt?.idem)
  const touchNote = ({ id, body, target }: { id: number; body: string; target?: NoteTarget }) => {
    shown.delete(id)
    if (owed.has(body)) owed.set(body, owed.get(body)! - 1)
    // An earlier version of the same note may be on the server.
    const made = target && madeOf(target)
    const earlier = backend.data.page_notes.find((note) => note.id === made)
    if (earlier && earlier.id !== id) touchNote(earlier)
  }
  /** What the laptop has deleted, and how many of it were left. Only the user can make it again. */
  const gone = new Map<string, number>()
  const countOf = (what: string) => {
    const { highlights, page_notes, bookmarks } = backend.data
    const notes = [...page_notes, ...highlights.flatMap(({ note }) => note ?? [])]
    return [
      ...highlights.map(({ quote }) => quote),
      ...notes.map(({ body }) => body),
      ...bookmarks.map(({ page }) => `bookmark ${page}`),
    ].filter((other) => other === what).length
  }
  /** Texts for a note that was there already. Such a change has no key. */
  const patched = new Set<string>()
  /** Of those, what was dropped without knowing whether it had arrived. */
  const edits = new Set<string>()
  backend.onRequest = ({ method }, body) => {
    if (body) sent.push(JSON.stringify(body))
    if (method === 'PATCH' && typeof body?.body === 'string') patched.add(body.body)
  }
  /** Of the laptop, until the user of the phone deletes or changes exactly that. */
  const theirs = new Map<
    number,
    { quote?: string; label?: string; body?: string; isPublic?: boolean }
  >()
  /** Both devices may have the same text: then it is allowed to stay. */
  const onLaptop: string[] = []
  let last: string[] = []
  /** With all that was joined in it. */
  const replace = (text: string) => {
    for (const part of wanted) if (text.includes(part)) wanted.delete(part)
  }
  const throwAway = (text: string) => {
    last.push(text)
    replace(text)
    thrown.add(text)
    sent = []
  }
  /** Notes that the user has deleted. One is still shown while it is not certain that it is gone. */
  const removed = new Set<number>()
  const isOnServer = (id: number) => {
    const { highlights, page_notes } = backend.data
    return [...page_notes, ...highlights.map(({ note }) => note)].some((note) => note?.id === id)
  }
  /** The same text may be shown twice, as a note of its own each time. Then only one is thrown away. */
  const throwAwayNote = (note: { id: number; body: string; target?: NoteTarget }) => {
    const { highlights, pageNotes } = tab.view()
    const all = [...pageNotes, ...highlights.flatMap((item) => item.note ?? [])]
    const same = all.filter(({ body }) => body === note.body).length - 1
    const made = note.target && madeOf(note.target)
    /**
     * Also one that the laptop has deleted, which is shown here until the next answer, and what this
     * one, still waiting, has become there already.
     */
    const isLeaving = (id: number) =>
      removed.has(id) || (actions === DELETING && id > 0 && (id === made || !isOnServer(id)))
    const uncertain = all.filter(({ id, body }) => body === note.body && id !== note.id && isLeaving(id))
    if (note.id > 0) removed.add(note.id)
    // The note of a highlight that the laptop has deleted is not shown, but still waits.
    const isElsewhere =
      actions === DELETING &&
      Object.values(tab.store.drafts.snapshot()).some(
        ({ body, target }) =>
          body === note.body &&
          target.kind === 'highlight' &&
          !highlights.some(({ key }) => key === target.key),
      )
    if (isElsewhere) replace(note.body)
    else if (same === 0) throwAway(note.body)
    else if (same === uncertain.length) replace(note.body)
  }
  /** The user has seen this highlight of the laptop, and deletes or changes its note. */
  const touches = (quote: string) => {
    for (const item of theirs.values()) if (item.quote === quote) item.body = undefined
  }
  const check = (when: string) => {
    const said = `${when}\n${trace.join('\n')}\n${everything()}`
    for (const text of thrown)
      expect(sent.join(), `sent ${text} again: ${said}`).not.toContain(`"${text}"`)
    expect(seenByOthers(), `seen: ${said}`).not.toContain(EMPTY)
    for (const id of shown) {
      const ids = backend.data.page_notes.map((note) => note.id)
      expect(ids, `${id} was shown, and went with a draft: ${said}`).toContain(id)
    }
    for (const [id, item] of theirs) {
      const { highlights, page_notes, bookmarks } = backend.data
      const label = `${JSON.stringify(item)} of the laptop: ${said}`
      if (item.label !== undefined) {
        const now = bookmarks.find((other) => other.id === id)
        expect(now, label).toBeDefined()
        if (item.label) expect(now!.label, label).toBe(item.label)
      } else if (item.quote) {
        const now = highlights.find((other) => other.id === id)
        expect(now, label).toBeDefined()
        if (item.isPublic) expect(now!.is_public, label).toBe(true)
        if (item.body) expect(now!.note?.body, label).toContain(item.body)
      } else {
        const now = page_notes.find((other) => other.id === id)
        expect([now?.body, now?.is_public], label).toEqual([item.body, item.isPublic])
      }
    }
  }

  async function phone(): Promise<string> {
    const { store, view } = tab
    const { highlights, pageNotes, bookmarks } = view()
    const text = `t${++count}.`
    const action = roll(actions)
    /** As the sheet does it. */
    const save = async (target: NoteTarget, page: number, isPublic: boolean) => {
      if (target.kind === 'highlight') {
        const item = highlights.find(({ key }) => key === target.key)
        if (item) gone.delete(item.quote)
      }
      const old = store.draftOf(target)
      // Another version of the same text, perhaps joined with that of the laptop.
      if (old) replace(old.body)
      store.putDraft({ target, body: text, is_public: isPublic, page })
      wanted.add(text)
      const result = await store.saveNote(target, text, isPublic).catch(() => 'failed')
      return `${JSON.stringify(target)} = ${text} ${result}`
    }
    if (action <= 1) {
      const n = 1 + roll(3)
      store.addHighlights([words(n)], roll(2) ? 'red' : 'green')
      thrown.delete(`kutipan ${n}`)
      gone.delete(`kutipan ${n}`)
      // If it is shown already, this is only another colour. It may be gone, as the user was told.
      if (!highlights.some(({ quote }) => quote === words(n).quote)) wanted.add(`kutipan ${n}`)
      return `mark ${n}`
    }
    if (action === 2) {
      const page = 4 + roll(2)
      return save(store.newPageNote(page), page, roll(2) === 1)
    }
    if (action <= 4) {
      const item = one(highlights)
      if (!item) return '-'
      if (item.note) {
        replace(item.note.body)
        touches(item.quote)
      }
      return save({ kind: 'highlight', key: item.key }, item.page, false)
    }
    if (action === 5) {
      const item = one(pageNotes)
      if (!item) return '-'
      replace(item.body)
      touchNote(item)
      if (!item.target) theirs.delete(item.id)
      return save(item.target ?? { kind: 'note', id: item.id }, item.page, roll(2) === 1)
    }
    if (action === 6) {
      const item = one(highlights)
      if (!item) return '-'
      const isPublic = roll(3) > 0
      if (!isPublic)
        for (const other of theirs.values()) if (other.quote === item.quote) other.isPublic = false
      store.setHighlightPublic(item.key, isPublic)
      return `public ${item.quote} ${isPublic}`
    }
    if (action === 7) {
      const item = one(highlights)
      if (!item) return '-'
      // What is still waiting here is our own, whatever looks like it.
      if (!store.outbox.get(item.key))
        for (const [id, other] of theirs) if (other.quote === item.quote) theirs.delete(id)
      if (item.note) throwAwayNote(item.note)
      const draft = store.draftOf({ kind: 'highlight', key: item.key })
      if (draft) replace(draft.body)
      wanted.delete(item.quote)
      store.removeHighlight(item.key)
      return `remove ${item.quote}`
    }
    if (action === 8) {
      const item = one(highlights.filter(({ note }) => note))
      if (!item) return '-'
      touches(item.quote)
      throwAwayNote(item.note!)
      store.removeHighlightNote(item.key)
      return `remove the note ${item.note!.body}`
    }
    if (action === 9) {
      const item = one(pageNotes)
      if (!item) return '-'
      touchNote(item)
      if (!item.target) theirs.delete(item.id)
      throwAwayNote(item)
      if (item.target) store.removeWaitingNote(item.target)
      else store.removePageNote(item.id)
      return `remove ${item.body}`
    }
    if (action === 10 || action >= 16) {
      const draft = one(Object.values(store.drafts.snapshot()).filter(({ auto }) => !auto))
      if (!draft) return '-'
      const { note } =
        highlights.find(
          ({ key }) => draft.target.kind === 'highlight' && key === draft.target.key,
        ) ?? {}
      const others = pageNotes.filter(({ target }) => !target)
      // Of two with the same text, one may still have to go with a draft that was dropped before.
      const going = Object.values(store.changes.snapshot()).flatMap((change) =>
        change.kind === 'discard-note' ? (change.draft.attempt?.sent ?? []) : [],
      )
      const there = others.filter(({ id }) => backend.data.page_notes.some((other) => other.id === id))
      for (const { id, body } of there) {
        const leaving = going.filter((old) => old.body === body).length
        if (leaving === 0) shown.add(id)
        else owed.set(body, there.filter((other) => other.body === body).length - leaving)
      }
      store.dropDraft(draft.target)
      if (note?.body === draft.body) return '-'
      // Of what was sent before, only what is not shown goes with it.
      const texts = [draft.body, ...(draft.attempt?.sent ?? []).map(({ body }) => body)]
      for (const old of new Set(texts)) {
        if (!others.some(({ body }) => body === old) && note?.body !== old) throwAway(old)
        else replace(old)
      }
      // It may have arrived, but is not sent again. After opening the app again only the request
      // tells what it was: the highlight has another key then.
      if (patched.has(draft.body) && !draft.attempt) edits.add(draft.body)
      return `drop ${draft.body}`
    }
    if (action >= 14) {
      // Going on with a draft, or with a new one. Nothing is saved.
      const draft = one(Object.values(store.drafts.snapshot()).filter(({ auto }) => !auto))
      const target = draft && roll(3) ? draft.target : store.newPageNote(4 + roll(2))
      const old = store.draftOf(target)
      if (old) replace(old.body)
      const page = old?.page ?? (target.kind === 'page' ? target.page : 1)
      store.putDraft({ target, body: text, is_public: old?.is_public ?? roll(2) === 1, page })
      wanted.add(text)
      return `type ${JSON.stringify(target)} = ${text}`
    }
    const page = 5 + roll(2)
    gone.delete(`bookmark ${page}`)
    const old = bookmarks.find((other) => other.page === page)
    if (!old) {
      store.addBookmark(page)
      return `bookmark ${page}`
    }
    for (const [id, item] of theirs)
      if (item.label !== undefined && [old.label, ''].includes(item.label)) {
        if (backend.data.bookmarks.find((other) => other.id === id)?.page === page)
          theirs.delete(id)
      }
    // AB-065: it replaces the label of another one, that the laptop has made after deleting this one.
    const now = backend.data.bookmarks.find((other) => other.page === page)
    if (actions === DELETING && now && now.id !== old.id) theirs.delete(now.id)
    if (roll(2)) {
      store.removeBookmark(page)
      return `no bookmark ${page} (${old.label})`
    }
    store.setBookmarkLabel(page, text)
    return `label ${page} ${text}`
  }

  function other(): string {
    const { bookmarks, highlights } = backend.data
    const text = `L${++count}.`
    const action = roll(actions === DELETING ? 7 : 4)
    if (action >= 4) return remove()
    if (action === 0) {
      const page = 5 + roll(2)
      if (bookmarks.some((bookmark) => bookmark.page === page)) return '-'
      const label = roll(3) ? text : ''
      const id = laptop.bookmark(page, label)
      gone.delete(`bookmark ${page}`)
      // One without a label is the same as ours, which the user may have deleted a moment ago.
      const change = tab.store.changes.get(`bookmark.b${page}`)
      const isDeleting = change?.kind === 'bookmark' && !change.value.present && !change.failed
      // AB-065, too: what was done here with one that the laptop has deleted is still to be sent.
      const isLate = actions === DELETING && change?.kind === 'bookmark' && change.was.present
      if ((label || !isDeleting) && !isLate) theirs.set(id, { label })
      return `laptop: bookmark ${page} ${label}`
    }
    if (action === 1) {
      const n = 1 + roll(3)
      if (highlights.some(({ quote }) => quote === words(n).quote)) return '-'
      const body = roll(2) ? text : undefined
      const isPublic = roll(2) === 1
      onLaptop.push(words(n).quote)
      gone.delete(words(n).quote)
      theirs.set(laptop.highlight(n, body, isPublic), {
        quote: words(n).quote,
        body,
        isPublic,
      })
      return `laptop: mark ${n} ${body}`
    }
    // The same text as a note of the phone.
    const same = one([...wanted].filter((body) => body.startsWith('t')))
    const body = action === 2 && same ? same : text
    const isPublic = roll(2) === 1
    onLaptop.push(body)
    gone.delete(body)
    theirs.set(backend.addNote(null, body, 4 + roll(2), isPublic).id, {
      body,
      isPublic,
    })
    return `laptop: note ${body}`
  }

  /** The laptop deletes something. What the phone has done with it since is another matter. */
  function remove(): string {
    const { data } = backend
    const { outbox, drafts, changes } = tab.store
    const waitingNotes = Object.values(drafts.snapshot())
    const isKeptHere = (note: { id: number; body: string }) =>
      waitingNotes.some(
        ({ body, target, attempt }) =>
          body === note.body ||
          (target.kind === 'note' && target.id === note.id) ||
          backend.madeWith('/api/notes', attempt?.idem) === note.id,
      )
    /** Texts go with it, unless this phone still has them. */
    const forget = (note: { id: number; body: string }) => {
      theirs.delete(note.id)
      touchNote(note)
      if (isKeptHere(note)) return
      replace(note.body)
      gone.set(note.body, countOf(note.body))
    }
    const item = one([
      ...data.highlights.filter(({ quote }) => !quote.startsWith(EMPTY)),
      ...data.page_notes.filter(({ body }) => !body.startsWith(EMPTY)),
      ...data.bookmarks,
    ])
    if (!item) return '-'
    theirs.delete(item.id)
    if ('quote' in item) {
      const { id, quote, note } = item
      const entries = Object.entries(outbox.snapshot()).filter(([, entry]) => entry.quote === quote)
      const hasDraft = waitingNotes.some(
        ({ highlight_id, target }) =>
          highlight_id === id ||
          (target.kind === 'highlight' && entries.some(([key]) => key === target.key)),
      )
      data.highlights = data.highlights.filter((other) => other !== item)
      if (note) forget(note)
      // One of the phone that has not arrived is another one, and is still made.
      if (entries.every(([, { idem }]) => backend.madeWith('/api/highlights', idem) !== undefined)) {
        wanted.delete(quote)
        // It is made again for a text that would be lost without it.
        if (!hasDraft) gone.set(quote, countOf(quote))
      }
      return `laptop: no mark ${quote}`
    }
    if ('body' in item) {
      data.page_notes = data.page_notes.filter((other) => other !== item)
      forget(item)
      return `laptop: no note ${item.body}`
    }
    data.bookmarks = data.bookmarks.filter((other) => other !== item)
    const change = changes.get(`bookmark.b${item.page}`)
    const isOwn =
      change?.kind === 'bookmark' &&
      backend.madeWith('/api/bookmarks', change.idem) === item.id &&
      !change.removed &&
      change.value.label === ''
    if (!change || isOwn) gone.set(`bookmark ${item.page}`, 0)
    return `laptop: no bookmark ${item.page}`
  }

  for (let step = 0; step < steps; step++) {
    const isOffline = roll(3) === 0
    onlineManager.setOnline(!isOffline)
    const breaks = roll(3)
    backend.failWhen(isOffline ? () => true : breaks === 0 ? () => roll(3) === 0 : null)
    backend.loseAnswers(!isOffline && roll(5) === 0)
    backend.delayWhen(() => roll(4) === 0)
    const kind = roll(10)
    last = []
    notices = []
    if (kind < 6) trace.push(`${isOffline ? 'offline ' : ''}${await phone()}`)
    else if (kind < 8) trace.push(other())
    else if (kind === 8) {
      trace.push('arrive')
      backend.arriveAll()
    } else {
      backend.failWhen(null)
      trace.push('open')
      tab = await open()
      await tab.store.retryUnsaved(true)
    }
    do await settle(3)
    while (tab.store.isBusy)
    // Then it may still be there, as the user is told.
    if (notices.some(({ text }) => /gagal dihapus|Belum pasti sudah terhapus/.test(text)))
      last.forEach((text) => thrown.delete(text))
    check(`after step ${step}`)
  }
  await settle()
  reconnect()
  backend.loseAnswers(false)
  backend.delayWhen(null)
  tab = await open()
  for (let i = 0; i < 3; i++) await tab.store.retryUnsaved(true)
  backend.arriveAll()
  await tab.store.refresh()
  check('in the end')
  const said = `${trace.join('\n')}\n${everything()}`
  // Nothing waits any more, except what the user has typed and not saved.
  expect(
    Object.values(tab.store.drafts.snapshot()).filter(({ auto }) => auto),
    said,
  ).toEqual([])
  expect(
    waiting().filter((name) => !name.includes('.notes.')),
    said,
  ).toEqual([])
  expect(everything(), said).not.toContain(EMPTY)
  const kept = everything() + JSON.stringify(tab.store.drafts.snapshot())
  for (const text of wanted) expect(kept, `lost ${text}: ${said}`).toContain(text)
  for (const text of thrown) {
    const isBack = everything().includes(`"${text}"`)
    // Then it is the note that the user sees, and can delete.
    if (edits.has(text)) {
      if (isBack) expect(JSON.stringify(tab.view()), `${text} is hidden: ${said}`).toContain(`"${text}"`)
    } else if (!onLaptop.includes(text))
      expect(everything(), `${text} is back: ${said}`).not.toContain(`"${text}"`)
  }
  for (const [body, count] of owed)
    expect(countOf(body), `${body} went with a draft: ${said}`).toBeGreaterThanOrEqual(count)
  for (const [what, count] of gone)
    expect(countOf(what), `${what} was deleted on the laptop: ${said}`).toBeLessThanOrEqual(count)
  // Each device may have marked the same words, before it knew of the other.
  for (const { quote } of backend.data.highlights) {
    const count = backend.data.highlights.filter((other) => other.quote === quote).length
    const most = 1 + onLaptop.filter((other) => other === quote).length
    expect(count, `${quote} twice: ${said}`).toBeLessThanOrEqual(most)
  }
})
