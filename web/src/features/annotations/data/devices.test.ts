import { onlineManager, QueryObserver } from '@tanstack/react-query'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { toast } from '@/components/toast'
import { startSession, type User } from '@/features/auth/current-user'
import { server } from '@/mocks/node'
import type { HighlightDraft } from '../engine'
import { fakeAnnotationApi } from './fakeApi'
import { annotationStore } from './store'
import type { NoteDraft, NoteTarget, Notice } from './types'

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
  return { client, store, view, reload }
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

describe('a bookmark that both devices have changed', () => {
  /** What the laptop does with the bookmark “lama”, that the phone still shows. */
  const make = (label: string) => {
    backend.data.bookmarks = []
    laptop.bookmark(5, label)
  }
  const LAPTOP = {
    nothing: () => {},
    'another label': () => (backend.data.bookmarks[0].label = 'laptop'),
    'no label any more': () => (backend.data.bookmarks[0].label = ''),
    'a new one with another label': () => make('laptop'),
    'a new one without a label': () => make(''),
    'a new one with the same label': () => make('lama'),
    deleted: () => (backend.data.bookmarks = []),
  }
  type Laptop = keyof typeof LAPTOP
  const PHONE = {
    'another label': ({ store }: Tab) => store.setBookmarkLabel(5, 'ponsel'),
    'no label any more': ({ store }: Tab) => store.setBookmarkLabel(5, ''),
    deleted: ({ store }: Tab) => store.removeBookmark(5),
    'deleted and set again': ({ store }: Tab) => {
      store.removeBookmark(5)
      store.addBookmark(5)
    },
    'deleted, which is undone': ({ store }: Tab) => {
      store.removeBookmark(5)
      notices.at(-1)!.action!.run()
    },
  }
  type Phone = keyof typeof PHONE

  const theirs = 'Bookmark halaman 5 sudah berlabel “laptop” dari perangkat lain.'
  const LABEL_UNUSED = `${theirs} Label “ponsel” tidak dipakai.`
  const LABEL_STAYS = `${theirs} Label itu tidak dihapus.`
  const BOOKMARK_STAYS = `${theirs} Bookmark itu tidak dihapus.`
  const GONE = 'Bookmark halaman 5 yang Anda ubah saat offline sudah dihapus di perangkat lain.'
  /**
   * The label in the end, or null without a bookmark, and what the user is told. In the order of
   * `PHONE`. It does not depend on how often it had to be sent.
   */
  type End = [label: string | null, told?: string]
  const both: End[] = [
    ['laptop', LABEL_UNUSED],
    ['laptop', LABEL_STAYS],
    ['laptop', BOOKMARK_STAYS],
    ['laptop', LABEL_STAYS],
    ['laptop'],
  ]
  const ENDS: Record<Laptop, End[]> = {
    nothing: [['ponsel'], [''], [null], [''], ['lama']],
    'another label': both,
    'no label any more': [['ponsel'], [''], [null], [''], ['']],
    'a new one with another label': both,
    'a new one without a label': [['ponsel'], [''], [''], [''], ['']],
    'a new one with the same label': [['ponsel'], [''], ['lama'], [''], ['lama']],
    deleted: [[null, GONE], [null, GONE], [null], [null, GONE], [null]],
  }
  const ANSWERS = ['arrives', 'fails first', 'is lost first', 'is lost before that'] as const
  const CELLS = (Object.keys(LAPTOP) as Laptop[]).flatMap((there) =>
    (Object.keys(PHONE) as Phone[]).flatMap((here, index) =>
      ANSWERS.map((answer) => ({ there, here, answer, end: ENDS[there][index] })),
    ),
  )

  it.each(CELLS)('laptop: $there; phone: $here; the answer $answer', async (cell) => {
    const { there, here, answer, end } = cell
    const [label, told] = end
    laptop.bookmark(5, 'lama')
    let tab = await open()
    lose()
    PHONE[here](tab)
    if (answer !== 'is lost before that') LAPTOP[there]()
    notices = []
    reconnect()
    if (answer !== 'arrives') {
      if (answer === 'fails first') backend.failWhen(({ method }) => method !== 'GET')
      else backend.loseAnswers(true)
      if (answer === 'is lost before that') {
        // Nor can the phone ask what has become of it: then it would be done.
        let isSent = false
        backend.failWhen(({ method }) => {
          isSent ||= method !== 'GET'
          return isSent && method === 'GET'
        })
      }
      await tab.store.retryUnsaved(true)
      backend.failWhen(null)
      backend.loseAnswers(false)
      if (answer === 'is lost before that') {
        // One that is deleted already can only be made anew.
        if (backend.data.bookmarks.length > 0) LAPTOP[there]()
        else if (there.startsWith('a new one')) LAPTOP[there]()
        else if (there !== 'nothing' && there !== 'deleted') return
      }
      tab = await open()
    }
    await tab.store.retryUnsaved(true)
    expect(backend.data.bookmarks.map((item) => item.label)).toEqual(label === null ? [] : [label])
    expect(notices.map(({ text }) => text)).toEqual(told ? [told] : [])
    expect(notices.every(({ tone }) => tone === 'info')).toBe(true)
    await tab.reload()
    expect(tab.view().bookmarks.map((item) => item.label)).toEqual(label === null ? [] : [label])
    expect(waiting()).toEqual([])
  })

  /** Only this device: what it sent online before is lost, on its way there or back. */
  const EARLIER = {
    'a label': ({ store }: Tab) => store.setBookmarkLabel(5, 'A'),
    'no label': ({ store }: Tab) => store.setBookmarkLabel(5, ''),
    'its deletion': ({ store }: Tab) => store.removeBookmark(5),
    'its deletion, undone': ({ store }: Tab) => {
      store.removeBookmark(5)
      notices.at(-1)!.action!.run()
    },
    'a new one': ({ store }: Tab) => {
      store.removeBookmark(5)
      store.addBookmark(5, 'A')
    },
  }
  /** Of what is shown, or else a new one. */
  const setLabel = ({ store, view }: Tab, label: string) =>
    view().bookmarks.length > 0 ? store.setBookmarkLabel(5, label) : store.addBookmark(5, label)
  const NEXT: Record<string, [string | null, (tab: Tab) => void]> = {
    'a label': ['B', (tab) => setLabel(tab, 'B')],
    'no label': ['', (tab) => setLabel(tab, '')],
    deleted: [null, ({ store }) => store.removeBookmark(5)],
    'deleted and set again': ['B', ({ store }) => {
      store.removeBookmark(5)
      store.addBookmark(5, 'B')
    }],
  }
  const OWN = (Object.keys(EARLIER) as (keyof typeof EARLIER)[]).flatMap((earlier) =>
    Object.keys(NEXT).flatMap((next) =>
      [true, false].flatMap((arrives) =>
        (['known', 'not known yet', 'known, and opened again'] as const).map((failure) => ({
          ...{ earlier, next, arrives, failure },
        })),
      ),
    ),
  )
  it.each(OWN)('one device sent $earlier (arrives: $arrives), the failure is $failure; then $next', async (cell) => {
    const { earlier, next, arrives, failure } = cell
    laptop.bookmark(5, 'lama')
    let tab = await open()
    let hasLeft = false
    backend.onRequest = ({ method }) => void (hasLeft ||= method !== 'GET')
    backend.loseAnswers(arrives)
    backend.failWhen(({ method }) => !arrives || (method === 'GET' && hasLeft))
    EARLIER[earlier](tab)
    if (failure === 'not known yet') onlineManager.setOnline(false)
    else {
      await settle(60)
      backend.loseAnswers(false)
      lose()
    }
    if (failure === 'known, and opened again') {
      backend.failWhen(null)
      tab = await open()
      lose()
    }
    const [label, act] = NEXT[next]
    act(tab)
    await settle()
    backend.loseAnswers(false)
    reconnect()
    await tab.store.retryUnsaved(true)
    expect(backend.data.bookmarks.map((item) => item.label)).toEqual(label === null ? [] : [label])
    expect(tab.view().bookmarks.map((item) => item.label)).toEqual(label === null ? [] : [label])
    expect(notices.map(({ text }) => text).join()).not.toContain('perangkat lain')
    expect(waiting()).toEqual([])
  })

  it('takes one request to change one, and one to delete it', async () => {
    const id = laptop.bookmark(5, 'lama')
    const { store, view } = await open()
    for (const [act, request] of [
      [() => store.setBookmarkLabel(5, 'baru'), 'PATCH'],
      [() => store.setBookmarkLabel(5, 'baru'), null],
      [() => store.removeBookmark(5), 'DELETE'],
    ] as const) {
      backend.requests.length = 0
      act()
      await settle()
      expect(backend.requests).toEqual(request ? [`${request} /api/bookmarks/${id}`] : [])
      expect(waiting()).toEqual([])
    }
    expect(view().bookmarks).toEqual([])
  })

  describe.each([0, 403, 429, 500, 502, 503])('while the server does not take it (%i)', (status) => {
    const fail = () => backend.failWhen(({ method }) => method !== 'GET', status)
    /** Exactly one message since the last time, with the way to try again. */
    const again = () => {
      expect(notices).toMatchObject([{ tone: 'error', action: { label: 'Coba lagi' } }])
      expect(notices[0].text).toMatch(/^Belum terkirim\./)
      return notices.splice(0)[0].action!.run
    }

    it.each([
      ['another label', 'baru', ({ store }: Tab) => store.setBookmarkLabel(5, 'baru')],
      ['no bookmark', null, ({ store }: Tab) => store.removeBookmark(5)],
    ])('%s waits, and says so each time it is tried', async (_, label, act) => {
      laptop.bookmark(5, 'lama')
      const { store, view } = await open()
      const labels = label === null ? [] : [label]
      fail()
      act({ store } as Tab)
      notices = [] // that it is deleted
      await settle()
      for (let i = 0; i < 2; i++) {
        expect(view().bookmarks.map((item) => item.label)).toEqual(labels)
        again()()
        await settle()
      }
      const run = again()
      // Nobody has asked for this one.
      await store.retryUnsaved(true)
      expect(notices).toEqual([])
      backend.failWhen(null)
      run()
      await settle()
      expect(notices).toEqual([])
      expect(backend.data.bookmarks.map((item) => item.label)).toEqual(labels)
      expect(waiting()).toEqual([])
    })

    it('what is done while one waits says so as well', async () => {
      laptop.bookmark(5, 'lama')
      const { store } = await open()
      fail()
      store.setBookmarkLabel(5, 'satu')
      await settle()
      again()
      store.setBookmarkLabel(5, 'dua')
      await settle()
      again()
      store.removeBookmark(5)
      const undo = notices.pop()!.action!.run
      await settle()
      again()
      undo()
      await settle()
      again()
      backend.failWhen(null)
      await store.retryUnsaved(true)
      expect(backend.data.bookmarks).toMatchObject([{ label: 'dua' }])
      expect(waiting()).toEqual([])
    })
  })

  it('says so as well when something else stops it before that', async () => {
    laptop.bookmark(5, 'lama')
    laptop.highlight(1)
    const { store, view } = await open()
    lose()
    store.setColor(view().highlights[0].key, 'red')
    store.setBookmarkLabel(5, 'baru')
    onlineManager.setOnline(true)
    backend.failWhen(({ method }) => method !== 'GET', 500)
    notices = []
    await store.retryUnsaved()
    expect(notices).toMatchObject([{ text: expect.stringMatching(/^Belum terkirim\./) as string }])
    // Without a bookmark that waits, nothing is said, as before.
    store.setBookmarkLabel(5, 'lama')
    await settle()
    notices = []
    await store.retryUnsaved()
    expect(notices).toEqual([])
  })

  it('says it above a sheet', async () => {
    laptop.bookmark(5, 'lama')
    const { store } = await open()
    const error = vi.spyOn(toast, 'error').mockImplementation(() => {})
    store.listen((notice) => notices.push(notice), () => true)
    backend.failWhen(({ method }) => method !== 'GET', 500)
    store.setBookmarkLabel(5, 'baru')
    await settle()
    const message = [expect.stringMatching(/^Belum terkirim\./), expect.any(String)]
    expect(error.mock.calls).toEqual([message])
    expect(notices).toEqual([])
    // The next one takes its place, and once everything is sent it goes.
    const dismiss = vi.spyOn(toast, 'dismiss').mockImplementation(() => {})
    store.removeBookmark(5)
    await settle()
    expect(error.mock.calls).toEqual([message, message])
    expect(error.mock.calls[1][1]).toBe(error.mock.calls[0][1])
    expect(dismiss).not.toHaveBeenCalled()
    backend.failWhen(null)
    await store.retryUnsaved(true)
    expect(dismiss.mock.calls).toEqual([[error.mock.calls[0][1]]])
  })

  it.each([false, true])('says nothing when the session ends while one waits (above a sheet: %s)', async (isCovered) => {
    laptop.bookmark(5, 'lama')
    const { store } = await open()
    const error = vi.spyOn(toast, 'error').mockImplementation(() => {})
    backend.failWhen(({ method }) => method !== 'GET', 500)
    store.setBookmarkLabel(5, 'satu')
    await settle()
    store.listen((notice) => notices.push(notice), () => isCovered)
    notices = []
    backend.failWhen(() => true, 401)
    store.setBookmarkLabel(5, 'dua')
    await settle()
    expect(notices).toEqual([])
    expect(error).not.toHaveBeenCalled()
    expect(waiting()).toHaveLength(1)
  })

  it('says why when not even the server can be asked', async () => {
    laptop.bookmark(5, 'lama')
    const { store } = await open()
    backend.failWhen(() => true, 500)
    for (const label of ['satu', 'dua']) {
      store.setBookmarkLabel(5, label)
      await settle()
      expect(notices).toMatchObject([{ tone: 'error', action: { label: 'Coba lagi' } }])
      expect(notices.splice(0)[0].text).toMatch(/^Belum terkirim\. (?!Tidak dapat terhubung)/)
    }
  })

  it('says that it is kept when the connection goes meanwhile', async () => {
    laptop.bookmark(5, 'lama')
    const { store } = await open()
    store.setBookmarkLabel(5, 'baru')
    lose()
    await settle()
    expect(notices).toMatchObject([{ tone: 'info', text: expect.stringMatching(/^Tersimpan di/) as string }])
  })

  it.each([
    ['another label', ['dua'], ({ store }: Tab) => store.setBookmarkLabel(5, 'dua')],
    ['no bookmark', [], ({ store }: Tab) => store.removeBookmark(5)],
  ])('a second change of which only the answer is lost is done: %s', async (_, labels, act) => {
    laptop.bookmark(5, 'lama')
    const { store } = await open()
    backend.failWhen(({ method }) => method !== 'GET', 500)
    store.setBookmarkLabel(5, 'satu')
    await settle()
    backend.failWhen(null)
    backend.loseAnswers(true)
    act({ store } as Tab)
    notices = [] // that it is deleted
    await settle()
    expect(notices).toEqual([])
    expect(backend.data.bookmarks.map((item) => item.label)).toEqual(labels)
    expect(waiting()).toEqual([])
  })

  it('a deletion is done as well when the server can be asked only a moment later', async () => {
    laptop.bookmark(5, 'lama')
    const { store } = await open()
    backend.loseAnswers(true)
    let asked = 0
    backend.failWhen(({ method }) => method === 'GET' && asked++ < 1)
    store.removeBookmark(5)
    notices = [] // that it is deleted
    await settle()
    expect(notices).toEqual([])
    expect(waiting()).toEqual([])
  })

  it.each([false, true])('says so when a bookmark is back, but not its label (nothing else answers: %s)', async (isLost) => {
    laptop.bookmark(5, 'lama')
    const { store, view } = await open()
    store.removeBookmark(5)
    const undo = notices.pop()!.action!.run
    await settle()
    backend.failWhen(({ method }) => method === 'PATCH' || (isLost && method === 'GET'), 503)
    undo()
    await settle()
    expect(notices).toMatchObject([{ tone: 'error', action: { label: 'Coba lagi' } }])
    expect(notices[0].text).toMatch(/^Belum terkirim\./)
    expect(view().bookmarks).toMatchObject([{ label: 'lama' }])
    backend.failWhen(null)
    notices.splice(0)[0].action!.run()
    await settle()
    expect(notices).toEqual([])
    expect(backend.data.bookmarks).toMatchObject([{ label: 'lama' }])
    expect(waiting()).toEqual([])
  })

  it('does not say that a bookmark waits after saying that it failed', async () => {
    const { store } = await open()
    backend.failWhen(({ method }) => method !== 'GET', 503)
    store.addBookmark(5)
    await settle()
    expect(notices.splice(0)).toMatchObject([{ text: expect.stringMatching(/^Bookmark gagal/) as string }])
    await store.retryUnsaved()
    expect(notices).toEqual([])
  })

  it('a newer label is sent when the server refuses the one before it', async () => {
    laptop.bookmark(5, 'lama')
    const { store, view } = await open()
    let refuse = () => {}
    const isHeld = new Promise<void>((resolve) => (refuse = resolve))
    server.use(
      http.patch('*/api/bookmarks/:id', async ({ request }) => {
        const { label } = (await request.clone().json()) as { label: string }
        if (label !== 'x') return undefined
        await isHeld
        const error = { code: 'validation_failed', message: 'Tidak valid' }
        return HttpResponse.json({ error }, { status: 422 })
      }),
    )
    store.setBookmarkLabel(5, 'x')
    await settle()
    store.setBookmarkLabel(5, 'y')
    refuse()
    await settle(60)
    await store.retryUnsaved(true)
    expect(backend.data.bookmarks).toMatchObject([{ label: 'y' }])
    expect(view().bookmarks).toMatchObject([{ label: 'y' }])
    expect(waiting()).toEqual([])
  })

  it('nothing is left to be sent when only the answer was lost', async () => {
    laptop.bookmark(5, 'lama')
    const { store } = await open()
    backend.loseAnswers(true)
    store.setBookmarkLabel(5, 'baru')
    await settle(60)
    expect(backend.data.bookmarks).toMatchObject([{ label: 'baru' }])
    expect(notices).toEqual([])
    expect(waiting()).toEqual([])
  })

  it.each([
    ['another label', ['baru'], ({ store }: Tab) => store.setBookmarkLabel(5, 'baru')],
    ['no bookmark', [], ({ store }: Tab) => store.removeBookmark(5)],
  ])('waits for its user when the session is over: %s', async (_, labels, act) => {
    laptop.bookmark(5, 'lama')
    const { store } = await open()
    backend.failWhen(({ method }) => method !== 'GET', 401)
    act({ store } as Tab)
    notices = []
    await settle()
    expect(notices).toEqual([])
    expect(waiting()).toHaveLength(1)
    backend.failWhen(null)
    const next = await open()
    await next.store.retryUnsaved(true)
    expect(backend.data.bookmarks.map((item) => item.label)).toEqual(labels)
    expect(waiting()).toEqual([])
  })

  const GONE_ONLINE = 'Bookmark halaman 5 yang Anda ubah sudah dihapus di perangkat lain.'
  it.each([
    ['online', GONE_ONLINE, false, false],
    ['offline', GONE, true, true],
    ['offline, then online', GONE_ONLINE, true, false],
  ])('says that it was changed offline only if it was (%s)', async (_, text, isFirstOffline, isLastOffline) => {
    laptop.bookmark(5, 'lama')
    const { store } = await open()
    for (const [label, isOffline] of [['satu', isFirstOffline], ['dua', isLastOffline]] as const) {
      if (isOffline) lose()
      else {
        onlineManager.setOnline(true)
        backend.failWhen(({ method }) => method !== 'GET', 500)
      }
      store.setBookmarkLabel(5, label)
      await settle()
    }
    backend.data.bookmarks = []
    reconnect()
    notices = []
    await store.retryUnsaved(true)
    expect(notices.map((notice) => notice.text)).toEqual([text])
  })

  it('still knows that it was changed offline after the one before it has arrived', async () => {
    laptop.bookmark(5, 'lama')
    const { store } = await open()
    const arrive = backend.holdAnswers()
    store.setBookmarkLabel(5, 'satu')
    await settle()
    onlineManager.setOnline(false)
    store.setBookmarkLabel(5, 'dua')
    arrive()
    await settle()
    backend.data.bookmarks = []
    reconnect()
    notices = []
    await store.retryUnsaved(true)
    expect(notices.map((notice) => notice.text)).toEqual([GONE])
  })

  it.each([
    ['Label gagal disimpan.', ({ store }: Tab) => store.setBookmarkLabel(5, 'baru')],
    ['Bookmark gagal dihapus.', ({ store }: Tab) => store.removeBookmark(5)],
  ])('what the server refuses is as before: %s', async (text, act) => {
    laptop.bookmark(5, 'lama')
    const { store, view } = await open()
    backend.failWhen(({ method }) => method !== 'GET', 422)
    act({ store } as Tab)
    await settle()
    expect(view().bookmarks).toMatchObject([{ label: 'lama' }])
    expect(notices.at(-1)?.text).toContain(text)
    expect(waiting()).toEqual([])
  })

  it('a label for one that the laptop has deleted is not kept', async () => {
    laptop.bookmark(5, 'lama')
    const { store, view } = await open()
    backend.data.bookmarks = []
    store.setBookmarkLabel(5, 'baru')
    await settle()
    expect(notices.map(({ text }) => text)).toEqual(['Bookmark ini sudah dihapus di perangkat lain.'])
    expect(view().bookmarks).toEqual([])
    expect(waiting()).toEqual([])
  })

  it('ours replaces an earlier one of ours, although the answer to that was lost', async () => {
    laptop.bookmark(5, 'lama')
    const { store } = await open()
    lose()
    store.setBookmarkLabel(5, 'pertama')
    reconnect()
    backend.loseAnswers(true)
    await store.retryUnsaved(true)
    expect(backend.data.bookmarks).toMatchObject([{ label: 'pertama' }])
    store.setBookmarkLabel(5, 'kedua')
    backend.loseAnswers(false)
    notices = []
    await store.retryUnsaved(true)
    expect(backend.data.bookmarks).toMatchObject([{ label: 'kedua' }])
    expect(notices).toEqual([])
    expect(waiting()).toEqual([])
  })

  it('is told once: what was said above a sheet is not said again behind it', async () => {
    laptop.bookmark(5, 'lama')
    laptop.highlight(1)
    const { store, view } = await open()
    const info = vi.spyOn(toast, 'info').mockImplementation(() => {})
    store.listen((notice) => notices.push(notice), () => true)
    lose()
    store.setBookmarkLabel(5, 'ponsel')
    store.setColor(view().highlights[0].key, 'red')
    backend.data.bookmarks[0].label = 'laptop'
    backend.data.highlights = []
    notices = []
    reconnect()
    await store.retryUnsaved(true)
    expect(info.mock.calls).toEqual([[LABEL_UNUSED]])
    expect(notices.map(({ text }) => text)).toEqual([
      'Highlight yang Anda ubah saat offline sudah dihapus di perangkat lain.',
    ])
  })

  it('says nothing when the user only wanted a bookmark on that page', async () => {
    const { store, view } = await open()
    lose()
    store.addBookmark(5)
    const id = laptop.bookmark(5, 'laptop')
    notices = []
    reconnect()
    await store.retryUnsaved(true)
    expect(backend.data.bookmarks).toMatchObject([{ id, label: 'laptop' }])
    expect(view().bookmarks).toMatchObject([{ id, label: 'laptop' }])
    expect(notices).toEqual([])
  })

  it('tells about each of them, when there are several', async () => {
    for (const page of [5, 6]) laptop.bookmark(page, 'lama')
    laptop.bookmark(7, 'lama')
    const { store } = await open()
    lose()
    for (const page of [5, 6, 7]) store.setBookmarkLabel(page, `ponsel ${page}`)
    for (const item of backend.data.bookmarks) item.label = `laptop ${item.page}`
    backend.data.bookmarks.pop()
    reconnect()
    await store.retryUnsaved(true)
    const text = notices.at(-1)!.text
    for (const page of [5, 6])
      expect(text).toContain(
        `Bookmark halaman ${page} sudah berlabel “laptop ${page}” dari perangkat lain. Label “ponsel ${page}” tidak dipakai.`,
      )
    expect(text).toContain('Bookmark halaman 7 yang Anda ubah saat offline sudah dihapus')
    expect(text.match(/Bookmark halaman/g)).toHaveLength(3)
  })

  it.each([
    ['another label', ({ store }: Tab) => store.setBookmarkLabel(5, 'terbaru'), 'Label “terbaru” tidak dipakai.'],
    ['deleted', ({ store }: Tab) => store.removeBookmark(5), 'Bookmark itu tidak dihapus.'],
  ])('what is done while the first change is on its way does not replace it either: %s', async (_, act, said) => {
    const { store, view } = await open()
    const id = laptop.bookmark(5, 'laptop') // not known here
    const release = backend.holdAnswers()
    store.addBookmark(5, 'ponsel')
    await settle()
    act({ store } as Tab)
    release()
    await settle()
    await store.retryUnsaved(true)
    expect(backend.data.bookmarks).toMatchObject([{ id, label: 'laptop' }])
    expect(view().bookmarks).toMatchObject([{ id, label: 'laptop' }])
    expect(notices.map(({ text }) => text).filter((text) => text.includes('“laptop”'))).toEqual([`${theirs} ${said}`])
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

describe('a text that is thrown away right after saving it', () => {
  type Write = (tab: Tab, body: string) => Promise<unknown>
  /** As the sheet does it. */
  const save: (target: NoteTarget, page: number, isPublic?: boolean) => Write =
    (target, page, isPublic = false) =>
    ({ store }, body) => {
      store.putDraft({ target, body, is_public: isPublic, page })
      return store.saveNote(target, body, isPublic).catch((error: unknown) => error)
    }
  const PAGE: NoteTarget = { kind: 'page', page: 4, draft: 'x1' }
  const lockOf = (name: string) => `agam.lock.annotations.${USER.id}.${BOOK}.note.${name}`
  /** Another tab is saving the same note. */
  const hold = (name: string) => {
    let release = () => {}
    void locks.request(lockOf(name), () => new Promise<void>((resolve) => (release = resolve)))
    return () => release()
  }
  const notesThere = () => [
    ...backend.data.page_notes,
    ...backend.data.highlights.flatMap(({ note }) => note ?? []),
  ]
  /** What is left when the app is opened again. */
  async function reopened() {
    reconnect()
    backend.loseAnswers(false)
    const next = await open()
    await next.store.retryUnsaved(true)
    await settle()
    // The first tab is still there, and may have done it.
    await next.reload()
    return next
  }

  it.each([false, true])('is not sent while its highlight is being saved (that fails: %s)', async (fails) => {
    const tab = await open()
    const release = backend.holdAnswers()
    if (fails) backend.loseAnswers(true)
    const [key] = tab.store.addHighlights([words(1)], 'yellow')
    tab.store.setHighlightPublic(key, true)
    const target = { kind: 'highlight', key } as const
    const result = save(target, 1)(tab, 'rahasia')
    await settle()
    tab.store.dropDraft(target)
    release()
    backend.loseAnswers(false)
    expect(await result).toBe('dropped')
    await settle()
    await reopened()
    expect(sent.join()).not.toContain('rahasia')
    expect(backend.data.highlights).toMatchObject([{ is_public: true, note: null }])
    expect(waiting()).toEqual([])
  })

  /** Notes that there are, and new ones: what is left of them, and how to write. */
  const NOTES: [string, () => { target: NoteTarget; page: number; left: object[] }][] = [
    [
      'a new note of a highlight',
      () => ({ target: { kind: 'highlight', key: `h${laptop.highlight(1, undefined, true)}` }, page: 1, left: [] }),
    ],
    [
      'the note of a highlight',
      () => ({
        target: { kind: 'highlight', key: `h${laptop.highlight(1, 'lama', true)}` },
        page: 1,
        left: [{ body: 'lama' }],
      }),
    ],
    ['a new page note', () => ({ target: PAGE, page: 4, left: [] })],
    [
      'a page note',
      () => ({
        target: { kind: 'note', id: backend.addNote(null, 'lama', 4, false).id },
        page: 4,
        left: [{ body: 'lama', is_public: false }],
      }),
    ],
  ]
  const nameOf = (target: NoteTarget) =>
    target.kind === 'highlight' ? target.key : target.kind === 'note' ? `n${target.id}` : target.draft!

  it.each(NOTES)('is not sent while another tab saves it: %s', async (_, make) => {
    for (const isOffline of [false, true]) {
      const { target, page, left } = make()
      const tab = await open()
      const release = hold(nameOf(target))
      const result = save(target, page, true)(tab, 'rahasia')
      await settle()
      if (isOffline) lose()
      tab.store.dropDraft(target)
      release()
      expect(await result).toBe('dropped')
      await reopened()
      expect(sent.join()).not.toContain('rahasia')
      expect(notesThere()).toMatchObject(left)
      expect(notesThere()).toHaveLength(left.length)
      expect(waiting()).toEqual([])
      backend.reset()
      backend.onRequest = (_, body) => void (body && sent.push(JSON.stringify(body)))
    }
  })

  it.each(NOTES)('is not sent when it is thrown away in another tab: %s', async (_, make) => {
    const { target, page, left } = make()
    const [tab, other] = [await open(), await open()]
    const release = hold(nameOf(target))
    const result = save(target, page, true)(tab, 'rahasia')
    await settle()
    other.store.dropDraft(target)
    release()
    expect(await result).toBe('dropped')
    await reopened()
    expect(sent.join()).not.toContain('rahasia')
    expect(notesThere()).toMatchObject(left)
  })

  it.each(
    NOTES.flatMap(([name, make]) =>
      ['answered', 'lost', 'closed', 'offline'].map((how) => [name, how, make] as const),
    ),
  )('is taken back when it is on its way: %s (%s)', async (_, how, make) => {
    const { target, page, left } = make()
    const tab = await open()
    const release = backend.holdAnswers()
    const result = save(target, page, true)(tab, 'rahasia')
    await settle()
    expect(everything()).toContain('rahasia')
    if (how === 'offline') lose()
    if (how === 'lost') backend.loseAnswers(true)
    tab.store.dropDraft(target)
    if (how === 'closed') backend.failWhen(() => true)
    else {
      release()
      const answer = await result
      if (how !== 'lost') expect(answer).toBe('withdrawn')
      await settle()
      if (how === 'answered') expect(waiting()).toEqual([])
    }
    if (how === 'closed') release()
    const next = await reopened()
    expect(everything()).not.toMatch(/rahasia|Dihapus/)
    expect(notesThere()).toMatchObject(left)
    expect(notesThere()).toHaveLength(left.length)
    const { highlights, pageNotes } = next.view()
    expect([...pageNotes, ...highlights.flatMap(({ note }) => note ?? [])]).toMatchObject(left)
    expect(waiting()).toEqual([])
  })

  it.each(NOTES)('leaves what the laptop has written instead: %s', async (_, make) => {
    const { target, page, left } = make()
    if (left.length === 0) return
    const tab = await open()
    const release = backend.holdAnswers()
    const result = save(target, page)(tab, 'rahasia')
    await settle()
    lose()
    tab.store.dropDraft(target)
    release()
    await result
    notesThere()[0].body = 'dari laptop'
    await reopened()
    expect(notesThere()).toMatchObject([{ body: 'dari laptop' }])
    expect(waiting()).toEqual([])
  })

  it.each(NOTES)('does not bring back what the laptop has deleted: %s', async (_, make) => {
    const { target, page } = make()
    const tab = await open()
    const release = backend.holdAnswers()
    const result = save(target, page)(tab, 'rahasia')
    await settle()
    lose()
    tab.store.dropDraft(target)
    release()
    await result
    backend.data.page_notes = []
    for (const item of backend.data.highlights) item.note = null
    await reopened()
    expect(notesThere()).toEqual([])
    expect(waiting()).toEqual([])
  })

  it.each(NOTES)('leaves what is typed after it: %s', async (_, make) => {
    for (const isSent of [false, true])
      for (const text of ['baru', 'rahasia']) {
        const { target, page, left } = make()
        const tab = await open()
        const release = isSent ? backend.holdAnswers() : hold(nameOf(target))
        const result = save(target, page)(tab, 'rahasia')
        await settle()
        tab.store.dropDraft(target)
        tab.store.putDraft({ target, body: text, is_public: false, page })
        release()
        expect(await result).toBe(isSent ? 'withdrawn' : 'dropped')
        await settle()
        expect(notesThere()).toMatchObject(left)
        expect(tab.store.draftOf(target)).toMatchObject({ body: text })
        expect(tab.store.hasTyped(target)).toBe(true)
        await tab.store.saveNote(target, text, false)
        await settle()
        expect(notesThere()).toMatchObject([{ body: text }])
        expect(notesThere()).toHaveLength(1)
        expect(waiting()).toEqual([])
        backend.reset()
      }
  })

  it.each(NOTES)('but what is only changed is saved, and stays typed: %s', async (_, make) => {
    const { target, page } = make()
    const tab = await open()
    const release = hold(nameOf(target))
    const result = save(target, page)(tab, 'satu')
    await settle()
    tab.store.putDraft({ target, body: 'satu dua', is_public: false, page })
    release()
    expect(await result).toBe('saved')
    expect(notesThere()).toMatchObject([{ body: 'satu' }])
    expect(tab.store.draftOf(target)).toMatchObject({ body: 'satu dua' })
    // Never sent, so there is nothing to take back.
    tab.store.dropDraft(target)
    await reopened()
    expect(notesThere()).toMatchObject([{ body: 'satu' }])
    expect(waiting()).toEqual([])
  })

  it.each(NOTES)('leaves the text that was waiting already: %s', async (_, make) => {
    for (const isSent of [false, true]) {
      const { target, page } = make()
      const tab = await open()
      lose()
      await tab.store.saveNote(target, 'menunggu', false)
      reconnect()
      const release = isSent ? backend.holdAnswers() : hold(nameOf(target))
      const result = save(target, page)(tab, 'rahasia')
      await settle()
      tab.store.dropDraft(target)
      expect(tab.store.draftOf(target)).toMatchObject({ body: 'menunggu' })
      release()
      expect(await result).toBe(isSent ? 'withdrawn' : 'dropped')
      await reopened()
      if (!isSent) expect(sent.join()).not.toContain('rahasia')
      expect(notesThere()).toMatchObject([{ body: 'menunggu' }])
      expect(notesThere()).toHaveLength(1)
      expect(waiting()).toEqual([])
      backend.reset()
      backend.onRequest = (_, body) => void (body && sent.push(JSON.stringify(body)))
    }
  })

  it.each(NOTES)('leaves it when saving the change failed before: %s', async (_, make) => {
    for (const hasArrived of [false, true]) {
      const { target, page } = make()
      const tab = await open()
      lose()
      await tab.store.saveNote(target, 'menunggu', false)
      onlineManager.setOnline(true)
      backend.failWhen(({ method }) => method === 'GET' || !hasArrived)
      backend.loseAnswers(true)
      expect(await save(target, page)(tab, 'rahasia')).toMatchObject({ status: 0 })
      expect(tab.store.draftOf(target)).toMatchObject({ body: 'rahasia' })
      sent = []
      tab.store.dropDraft(target)
      await reopened()
      expect(sent.join()).not.toContain('rahasia')
      expect(notesThere()).toMatchObject([{ body: 'menunggu' }])
      expect(notesThere()).toHaveLength(1)
      expect(waiting()).toEqual([])
      backend.reset()
      backend.onRequest = (_, body) => void (body && sent.push(JSON.stringify(body)))
    }
  })

  it.each(NOTES)('is taken back after saving it had failed: %s', async (_, make) => {
    const { target, page, left } = make()
    const tab = await open()
    backend.loseAnswers(true)
    backend.failWhen(({ method }) => method === 'GET')
    expect(await save(target, page, true)(tab, 'rahasia')).toMatchObject({ status: 0 })
    expect(everything()).toContain('rahasia')
    lose()
    tab.store.dropDraft(target)
    await reopened()
    expect(everything()).not.toMatch(/rahasia|Dihapus/)
    expect(notesThere()).toMatchObject(left)
    expect(notesThere()).toHaveLength(left.length)
    expect(waiting()).toEqual([])
  })

  it.each([false, true])('does not undo a newer text for the same highlight (saved: %s)', async (isSaved) => {
    const { store } = await open()
    const [key] = store.addHighlights([words(1)], 'yellow')
    await settle()
    const target = { kind: 'highlight', key } as const
    await store.saveNote(target, 'lama', false)
    backend.failWhen(() => true)
    expect(await save(target, 1)({ store } as Tab, 'rahasia')).toMatchObject({ status: 0 })
    // After opening the app again the highlight has another key, and the old draft is still there.
    const next = await reopened()
    lose()
    const now = { kind: 'highlight', key: next.view().highlights[0].key } as const
    expect(now.key).not.toBe(key)
    if (isSaved) await next.store.saveNote(now, 'baru', false)
    else next.store.putDraft({ target: now, body: 'baru', is_public: false, page: 1 })
    next.store.dropDraft(target)
    backend.data.highlights[0].note!.body = 'rahasia' // arrives only now
    const last = await reopened()
    expect(notesThere()).toMatchObject([{ body: isSaved ? 'baru' : 'lama' }])
    const typed = Object.values(last.store.drafts.snapshot()).map(({ body }) => body)
    expect(typed).toEqual(isSaved ? [] : ['baru'])
  })

  /** Those that there are already. */
  const OLD_NOTES = NOTES.filter(([name]) => !name.includes('new'))
  /** Saves `text`, and erases it while it is on its way. */
  async function saveAndErase(tab: Tab, target: NoteTarget, page: number, text: string, isPublic = false) {
    const release = backend.holdAnswers()
    const result = save(target, page, isPublic)(tab, text)
    await settle()
    expect(everything()).toContain(text)
    tab.store.dropDraft(target)
    return async () => {
      release()
      await result
      await settle()
    }
  }

  it.each(OLD_NOTES)('is taken back each time: %s', async (_, make) => {
    const { target, page, left } = make()
    const tab = await open()
    const release = await saveAndErase(tab, target, page, 'rahasia1')
    tab.store.putDraft({ target, body: 'rahasia2', is_public: false, page })
    await release()
    expect(notesThere()).toMatchObject(left)
    await (await saveAndErase(tab, target, page, 'rahasia2'))()
    expect(tab.store.hasTyped(target)).toBe(false)
    expect(notesThere()).toMatchObject(left)
    await reopened()
    expect(notesThere()).toMatchObject(left)
    expect(waiting()).toEqual([])
  })

  it.each(OLD_NOTES)('is taken back after a change made offline has arrived: %s', async (_, make) => {
    const { target, page } = make()
    const tab = await open()
    lose()
    await tab.store.saveNote(target, 'menunggu', false)
    reconnect()
    const release = backend.holdAnswers()
    void tab.store.retryUnsaved(true)
    await settle()
    tab.store.putDraft({ target, body: 'rahasia', is_public: false, page })
    release()
    await settle()
    expect(notesThere()).toMatchObject([{ body: 'menunggu' }])
    await (await saveAndErase(tab, target, page, 'rahasia'))()
    expect(tab.store.hasTyped(target)).toBe(false)
    expect(notesThere()).toMatchObject([{ body: 'menunggu' }])
    await reopened()
    expect(waiting()).toEqual([])
  })

  it.each(OLD_NOTES)('is taken back with a draft of an older version of the app: %s', async (_, make) => {
    const { target, page, left } = make()
    const tab = await open()
    tab.store.putDraft({ target, body: 'rahasia', is_public: false, page })
    const name = nameOf(target)
    // That version forgot what the note had said, but not what was sent for it.
    const sent = [{ body: 'dulu', is_public: false }]
    tab.store.drafts.put(name, { ...tab.store.drafts.get(name)!, sent })
    const next = await open()
    await (await saveAndErase(next, target, page, 'rahasia'))()
    expect(next.store.hasTyped(target)).toBe(false)
    expect(notesThere()).toMatchObject(left)
    await reopened()
    expect(waiting()).toEqual([])
  })

  it.each([
    ['before it arrives', false, { is_public: false }, { body: 'lama', is_public: false }],
    ['after it, with the text', true, { body: 'dari laptop' }, { body: 'dari laptop', is_public: false }],
    ['after it', true, { is_public: false }, { body: 'lama', is_public: false }],
  ])('does not make public what the laptop has made private %s', async (_, arrives, change, left) => {
    const note = backend.addNote(null, 'lama', 4, true)
    const target = { kind: 'note', id: note.id } as const
    const tab = await open()
    backend.loseAnswers(true)
    backend.failWhen(({ method }) => method === 'GET' || !arrives)
    // In the last one, the phone has not touched who can see it.
    const isPublic = arrives && !('body' in change)
    expect(await save(target, 4, isPublic)(tab, 'rahasia')).toMatchObject({ status: 0 })
    lose()
    tab.store.dropDraft(target)
    Object.assign(note, change)
    await reopened()
    expect(backend.data.page_notes).toMatchObject([left])
    expect(sent.join()).not.toContain('"lama","is_public":true')
    expect(waiting()).toEqual([])
  })

  it.each([false, true])('makes it public again if only that was changed (arrived: %s)', async (arrives) => {
    const note = backend.addNote(null, 'lama', 4, true)
    const target = { kind: 'note', id: note.id } as const
    const tab = await open()
    backend.loseAnswers(true)
    backend.failWhen(({ method }) => method === 'GET' || !arrives)
    await save(target, 4, false)(tab, 'rahasia')
    lose()
    tab.store.dropDraft(target)
    await reopened()
    expect(backend.data.page_notes).toMatchObject([{ body: 'lama', is_public: true }])
    expect(waiting()).toEqual([])
  })

  it('is not sent when saving it first had to save its highlight', async () => {
    const tab = await open()
    backend.failWhen(() => true)
    const [key] = tab.store.addHighlights([words(1)], 'yellow')
    await settle()
    backend.failWhen(null)
    const target = { kind: 'highlight', key } as const
    const release = backend.holdAnswers()
    const result = save(target, 1)(tab, 'rahasia')
    await settle()
    expect(backend.data.highlights).toHaveLength(1)
    tab.store.dropDraft(target)
    release()
    expect(await result).toBe('dropped')
    await reopened()
    expect(sent.join()).not.toContain('rahasia')
    expect(backend.data.highlights).toMatchObject([{ note: null }])
    expect(waiting()).toEqual([])
  })

  it.each(OLD_NOTES)('leaves the text of the laptop that it was joined with: %s', async (_, make) => {
    for (const fails of [false, true]) {
      const { target, page } = make()
      const tab = await open()
      lose()
      await tab.store.saveNote(target, 'menunggu', false)
      notesThere()[0].body = 'dari laptop'
      reconnect()
      await tab.reload()
      const release = backend.holdAnswers()
      if (fails) {
        backend.loseAnswers(true)
        backend.failWhen(({ method }) => method === 'GET')
      }
      const result = save(target, page)(tab, 'baru')
      await settle()
      if (fails) release()
      if (fails) await result
      expect(notesThere()).toMatchObject([{ body: 'dari laptop\n\nbaru' }])
      tab.store.dropDraft(target)
      release()
      await result
      await reopened()
      expect(notesThere()[0].body).toContain('dari laptop')
      expect(waiting()).toEqual([])
      backend.reset()
      backend.onRequest = (_, body) => void (body && sent.push(JSON.stringify(body)))
    }
  })

  it.each(OLD_NOTES)('leaves nothing to be sent when the server has refused it: %s', async (_, make) => {
    const { target, page } = make()
    const tab = await open()
    backend.failWhen(({ method }) => method === 'PATCH', 422)
    expect(await save(target, page)(tab, 'rahasia')).toMatchObject({ status: 422 })
    lose()
    tab.store.dropDraft(target)
    expect(waiting()).toEqual([])
  })

  it.each(
    OLD_NOTES.flatMap(([name, make]) => [0, 422].map((status) => [name, status, make] as const)),
  )('gives way to what the laptop wrote after an earlier attempt: %s (%i)', async (_, status, make) => {
    const { target, page } = make()
    const tab = await open()
    backend.failWhen(({ method }) => method === 'PATCH', status)
    expect(await save(target, page)(tab, 'pertama')).toMatchObject({ status })
    backend.failWhen(null)
    notesThere()[0].body = 'dari laptop'
    await tab.reload()
    await (await saveAndErase(tab, target, page, 'rahasia'))()
    await reopened()
    expect(notesThere()).toMatchObject([{ body: 'dari laptop' }])
    expect(waiting()).toEqual([])
  })

  it.each(OLD_NOTES)('is saved when it was seen there before it was erased: %s', async (_, make) => {
    const { target, page } = make()
    const tab = await open()
    const release = backend.holdAnswers()
    const result = save(target, page)(tab, 'baru')
    await settle()
    // Read again, before the answer comes: now it is a note like any other.
    tab.client.setQueryData(tab.store.queryKey, structuredClone(backend.data))
    tab.store.dropDraft(target)
    release()
    expect(await result).toBe('saved')
    await reopened()
    expect(notesThere()).toMatchObject([{ body: 'baru' }])
    expect(waiting()).toEqual([])
  })

  it('does not come back in a tab that has not heard that the other one has sent it', async () => {
    const tab = await open()
    tab.store.putDraft({ target: PAGE, body: 'baru', is_public: false, page: 4 })
    // Tried once, so that it can be recognised, and waiting since.
    backend.failWhen(() => true)
    await expect(tab.store.saveNote(PAGE, 'baru', false)).rejects.toMatchObject({ status: 0 })
    lose()
    expect(await tab.store.saveNote(PAGE, 'baru', false)).toBe('kept')
    reconnect()
    const other = await open()
    expect(other.view().pageNotes).toMatchObject([{ id: 0, body: 'baru' }])
    await tab.store.retryUnsaved(true)
    expect(notesThere()).toMatchObject([{ body: 'baru' }])
    expect(waiting()).toEqual([])
    await other.reload()
    expect(waiting()).toEqual([])
  })

  it.each(OLD_NOTES)('is taken back by typing what was there, whatever the laptop has done since: %s', async (_, make) => {
    const { target, page } = make()
    const tab = await open()
    lose()
    await tab.store.saveNote(target, 'menunggu', false)
    notesThere()[0].body = 'dari laptop'
    reconnect()
    await tab.reload()
    const release = backend.holdAnswers()
    const result = tab.store.saveNote(target, 'rahasia', false)
    await settle()
    expect(notesThere()[0].body).toContain('rahasia')
    tab.store.write({ target, body: 'menunggu', is_public: false, page })
    release()
    expect(await result).toBe('withdrawn')
    await reopened()
    expect(notesThere()[0].body).toBe('dari laptop\n\nmenunggu')
    expect(waiting()).toEqual([])
  })

  it('is private when the laptop says so before it is thrown away, but after saving it has failed', async () => {
    const note = backend.addNote(null, 'lama', 4, true)
    const target = { kind: 'note', id: note.id } as const
    const page = 4
    const tab = await open()
    lose()
    await tab.store.saveNote(target, 'menunggu', true)
    // Saving fails, and only a later attempt sees what the laptop has done.
    onlineManager.setOnline(true)
    expect(await save(target, page, true)(tab, 'rahasia')).toMatchObject({ status: 0 })
    note.is_public = false
    backend.failWhen(({ method }) => method !== 'GET')
    await tab.store.retryUnsaved(true)
    tab.store.dropDraft(target)
    await reopened()
    expect(notesThere()).toMatchObject([{ body: 'menunggu', is_public: false }])
  })

  it.each([
    [true, false],
    [true, true],
    [false, false],
    [false, true],
  ])('is as the user says after it was put back (arrived: %s, public: %s)', async (arrives, isPublic) => {
    const { store, view } = await open()
    store.putDraft({ target: PAGE, body: 'A', is_public: !isPublic, page: 4 })
    const release = backend.holdAnswers()
    const first = store.saveNote(PAGE, 'A', !isPublic)
    await settle()
    store.putDraft({ target: PAGE, body: 'A rahasia', is_public: !isPublic, page: 4 })
    release()
    expect(await first).toBe('saved')
    backend.loseAnswers(arrives)
    backend.failWhen(({ method }) => method === 'GET' || !arrives)
    await expect(store.saveNote(PAGE, 'A rahasia', !isPublic)).rejects.toMatchObject({ status: 0 })
    lose()
    store.dropDraft(PAGE)
    const [{ target, id }] = view().pageNotes
    if (target) store.setWaitingNotePublic(target, isPublic)
    else store.setPageNotePublic(id, isPublic)
    backend.loseAnswers(false)
    await reopened()
    expect(backend.data.page_notes).toMatchObject([{ body: 'A', is_public: isPublic }])
  })

  it('is not sent as a new note after the laptop has deleted the old one', async () => {
    for (const [, make] of OLD_NOTES)
      for (const next of [undefined, 'baru']) {
        const { target, page } = make()
        const tab = await open()
        backend.data.page_notes = []
        for (const item of backend.data.highlights) item.note = null
        const release = backend.holdAnswers()
        const result = save(target, page)(tab, 'rahasia')
        await settle()
        tab.store.dropDraft(target)
        if (next) tab.store.putDraft({ target, body: next, is_public: false, page })
        release()
        expect(await result).toBe('dropped')
        await reopened()
        expect(notesThere()).toEqual([])
        expect(waiting()).toHaveLength(next ? 1 : 0)
        backend.reset()
        localStorage.clear()
      }
  })

  it('is not sent for a draft whose note is gone already', async () => {
    const tab = await open()
    await (await saveAndErase(tab, PAGE, 4, 'rahasia1'))()
    expect(notesThere()).toEqual([])
    tab.store.putDraft({ target: PAGE, body: 'rahasia2', is_public: false, page: 4 })
    tab.store.drafts.put('x1', { ...tab.store.drafts.get('x1')!, note_id: 9999 })
    const release = backend.holdAnswers()
    const result = tab.store.saveNote(PAGE, 'rahasia2', false)
    await settle()
    tab.store.dropDraft(PAGE)
    tab.store.putDraft({ target: PAGE, body: 'baru', is_public: false, page: 4 })
    release()
    expect(await result).toBe('dropped')
    await reopened()
    expect(notesThere()).toEqual([])
    expect(sent.join()).not.toContain('"page":4,"body":"rahasia2"')
  })

  it.each(OLD_NOTES)('gives way to an earlier attempt that turns out to have arrived: %s', async (_, make) => {
    const { target, page } = make()
    const tab = await open()
    backend.loseAnswers(true)
    backend.failWhen(({ method }) => method === 'GET')
    expect(await save(target, page)(tab, 'pertama')).toMatchObject({ status: 0 })
    backend.loseAnswers(false)
    backend.failWhen(null)
    await tab.reload()
    await (await saveAndErase(tab, target, page, 'rahasia'))()
    await reopened()
    expect(notesThere()).toMatchObject([{ body: 'pertama' }])
    expect(waiting()).toEqual([])
  })

  it.each(NOTES)('is not sent after saving it had failed twice: %s', async (_, make) => {
    const { target, page } = make()
    const tab = await open()
    lose()
    await tab.store.saveNote(target, 'menunggu', false)
    onlineManager.setOnline(true)
    expect(await save(target, page)(tab, 'rahasia')).toMatchObject({ status: 0 })
    expect(await save(target, page)(tab, 'rahasia')).toMatchObject({ status: 0 })
    sent = []
    tab.store.dropDraft(target)
    expect(tab.store.draftOf(target)).toMatchObject({ body: 'menunggu' })
    await reopened()
    expect(sent.join()).not.toContain('rahasia')
    expect(notesThere()).toMatchObject([{ body: 'menunggu' }])
    expect(waiting()).toEqual([])
  })

  it.each(NOTES)('but stays when it was saved offline after that had failed: %s', async (_, make) => {
    const { target, page } = make()
    const tab = await open()
    lose()
    await tab.store.saveNote(target, 'menunggu', false)
    onlineManager.setOnline(true)
    expect(await save(target, page)(tab, 'baru')).toMatchObject({ status: 0 })
    onlineManager.setOnline(false)
    expect(await save(target, page)(tab, 'baru')).toBe('kept')
    tab.store.dropDraft(target)
    await reopened()
    expect(notesThere()).toMatchObject([{ body: 'baru' }])
    expect(waiting()).toEqual([])
  })

  it.each([false, true])('is not sent for a note that waits under another name (saving it failed: %s)', async (fails) => {
    const tab = await open()
    const removed = backend.addNote(null, 'menunggu', 4)
    await tab.reload()
    lose()
    tab.store.removePageNote(removed.id)
    reconnect()
    // Undone after the server has done it: the same note, made anew.
    const target = { kind: 'note', id: removed.id } as const
    tab.store.changes.remove(`delete.n${removed.id}`)
    tab.store.putDraft({ target: PAGE, body: 'menunggu', is_public: false, page: 4 })
    tab.store.drafts.put('x1', { ...tab.store.drafts.get('x1')!, auto: true, note_id: removed.id })
    const release = fails ? () => {} : hold('x1')
    if (fails) backend.failWhen(() => true)
    const result = save(target, 4)(tab, 'rahasia')
    await settle()
    if (fails) expect(await result).toMatchObject({ status: 0 })
    sent = []
    tab.store.dropDraft(target)
    release()
    if (!fails) expect(await result).toBe('dropped')
    await reopened()
    expect(sent.join()).not.toContain('rahasia')
    expect(backend.data.page_notes).toMatchObject([{ body: 'menunggu' }])
    expect(waiting()).toEqual([])
  })

  it.each([false, true])('leaves what is typed on a waiting text that is deleted (undone: %s)', async (isUndone) => {
    const { target, page } = NOTES[0][1]()
    const { store, view } = await open()
    lose()
    await store.saveNote(target, 'menunggu', false)
    store.putDraft({ target, body: 'masih ditulis', is_public: false, page })
    store.removeHighlightNote(view().highlights[0].key)
    expect(view().highlights).toMatchObject([{ note: null }])
    expect(store.draftOf(target)).toMatchObject({ body: 'masih ditulis' })
    if (isUndone) notices.findLast(({ action }) => action?.label === 'Urungkan')!.action!.run()
    const next = await reopened()
    expect(notesThere()).toMatchObject(isUndone ? [{ body: 'menunggu' }] : [])
    expect(Object.values(next.store.drafts.snapshot())).toMatchObject([{ body: 'masih ditulis' }])
  })

  it('is not sent either when it was waiting, and is deleted while that is being sent', async () => {
    const tab = await open()
    lose()
    const [key] = tab.store.addHighlights([words(1)], 'yellow')
    await tab.store.saveNote({ kind: 'highlight', key }, 'rahasia', false)
    await tab.store.saveNote(PAGE, 'rahasia juga', true)
    reconnect()
    const releases = [hold(key), hold('x1')]
    void tab.store.retryUnsaved(true)
    await settle()
    tab.store.removeHighlightNote(tab.view().highlights[0].key)
    tab.store.removeWaitingNote(PAGE)
    releases.forEach((release) => release())
    await settle()
    await reopened()
    expect(sent.join()).not.toContain('rahasia')
    expect(notesThere()).toEqual([])
    expect(backend.data.highlights).toHaveLength(1)
    expect(waiting()).toEqual([])
  })

  /**
   * Every way that leads there: what was there before the user presses Simpan, how that goes, and when
   * the text is thrown away. In the end the server must have what was there without it.
   */
  const BEFORE = [
    'nothing',
    'a text that waits',
    'a text on its way',
    'a text that arrived without an answer',
    'the same, seen since',
    'a text that is still to be taken back',
  ] as const
  const SAVING_IT = ['works', 'fails', 'loses the answer', 'loses the connection'] as const
  const THROWN = ['before it is sent', 'on its way', 'afterwards'] as const
  /** Who sees the note before, and with the text that is thrown away: `is_public` of both. */
  const SEEN = [
    [false, true],
    [true, true],
    [true, false],
  ] as const
  /** What the laptop does with the note right before the text is thrown away, not seen here yet. */
  const LAPTOP = ['nothing', 'the text', 'who sees it'] as const
  const CELLS = NOTES.flatMap(([kind, make]) =>
    BEFORE.flatMap((before) =>
      SAVING_IT.flatMap((saving) =>
        THROWN.flatMap((thrown) =>
          (kind.includes('highlight') ? SEEN.slice(0, 1) : SEEN).flatMap(([wasPublic, isPublic]) =>
            LAPTOP.filter((changes) =>
              changes === 'who sees it' ? !kind.includes('highlight') : !(wasPublic && isPublic),
            ).map((changes) => ({ kind, before, saving, thrown, wasPublic, isPublic, changes, make })),
          ),
        ),
      ),
    ),
  )
  const CELL =
    '$kind, $before; saving $saving, thrown away $thrown; public: $wasPublic, then $isPublic; the laptop changes $changes'
  it.each(CELLS)(CELL, async ({ before, saving, thrown, wasPublic, isPublic, changes, make }) => {
    const { target, page, left } = make()
    for (const note of backend.data.page_notes) note.is_public = wasPublic
    const name = nameOf(target)
    const isNew = left.length === 0
    const tab = await open()
    const { store } = tab
    const quiet = async (of = store) => {
      do await settle(6)
      while (of.isBusy)
    }
    let release = () => {}
    if (before === 'a text that is still to be taken back') {
      release = await saveAndErase(tab, target, page, 'dibuang', isPublic)
      lose()
      release()
      await quiet()
      reconnect()
      expect(waiting()).toHaveLength(1)
    } else if (before !== 'nothing') {
      lose()
      await store.saveNote(target, 'menunggu', wasPublic)
      reconnect()
    }
    if (before === 'a text on its way') {
      release = backend.holdAnswers()
      void store.retryUnsaved(true)
      await settle(12)
      expect(everything()).toContain('menunggu')
    }
    if (before === 'a text that arrived without an answer' || before === 'the same, seen since') {
      let hasLeft = false
      backend.onRequest = (_, body) => void (hasLeft ||= body !== null)
      backend.failWhen(({ method }) => method === 'GET' && hasLeft)
      backend.loseAnswers(true)
      await store.retryUnsaved(true)
      expect(everything()).toContain('menunggu')
      reconnect()
      backend.loseAnswers(false)
      if (before === 'the same, seen since') await tab.reload()
    }

    // Until that has gone, the new one is only kept here, and the user is told so. The form is closed then.
    const isKept = isNew && target.kind === 'highlight' && before === 'a text that is still to be taken back'
    const TEXT = 'rahasia'
    let isThrown = false
    /** The note as the laptop has left it. */
    let change: { body: string; is_public: boolean } | undefined
    /** Every text that is sent after it was thrown away. */
    const late: string[] = []
    const drop = () => {
      if (isThrown) return
      isThrown = true
      // Not an earlier one that is still to be deleted.
      const note = notesThere().find(({ body }) => body !== 'dibuang')
      if (note && !isKept && changes !== 'nothing') {
        if (changes === 'the text') note.body = 'dari laptop'
        else note.is_public = !note.is_public
        change = { ...note }
      }
      store.dropDraft(target)
    }
    let hasLeft = false
    let answer = () => {}
    const isFailing = () => (saving === 'fails' || (saving === 'loses the answer' && hasLeft))
    backend.onRequest = (_, body) => {
      const isIt = JSON.stringify(body).includes(TEXT)
      if (isIt && isThrown) late.push(JSON.stringify(body))
      if (isIt && thrown === 'on its way' && !isKept) {
        // There is no answer to wait for.
        if (saving === 'fails') drop()
        else if (!hasLeft) answer = backend.holdAnswers()
      }
      hasLeft ||= isIt
    }
    backend.failWhen(({ method }) => isFailing() && (saving === 'fails' || method === 'GET'))
    let result: unknown
    if (isKept) {
      release()
      result = await save(target, page, isPublic)(tab, TEXT)
      drop()
      expect(result).toBe('kept')
    } else if (thrown === 'before it is sent') {
      if (saving === 'loses the connection') lose()
      const free = before === 'a text on its way' ? release : hold(name)
      // Without a connection, saving is done at once: then it is only typed.
      if (saving === 'loses the connection') store.putDraft({ target, body: TEXT, is_public: isPublic, page })
      const saved = saving === 'loses the connection' ? undefined : save(target, page, isPublic)(tab, TEXT)
      await settle(6)
      drop()
      free()
      result = await saved
      if (saved) expect(result).toBe('dropped')
    } else {
      release()
      if (saving === 'loses the connection' && thrown === 'afterwards') lose()
      if (saving === 'loses the answer') backend.loseAnswers(true)
      const saved = save(target, page, isPublic)(tab, TEXT)
      if (thrown === 'on its way') {
        for (let i = 0; i < 60 && !hasLeft; i++) await settle(3)
        // Without an answer to what is asked first, it is not sent at all.
        if (saving === 'works' || saving === 'loses the connection') expect(hasLeft).toBe(true)
        if (saving === 'loses the connection') lose()
        if (saving !== 'fails') drop()
      }
      answer()
      result = await saved
      drop()
      if (thrown === 'on its way') expect(result).not.toBe('saved')
    }
    const isStored = result === 'saved' || result === 'kept'
    const isTold = thrown === 'afterwards' && (saving === 'works' || saving === 'loses the connection')
    expect(isStored).toBe(isKept || isTold)
    expect(store.hasTyped(target)).toBe(false)
    await quiet()

    const old = before === 'nothing' || before === 'a text that is still to be taken back'
    const wanted = isStored ? [TEXT] : old ? (isNew ? [] : ['lama']) : ['menunggu']
    const check = () => {
      const notes = notesThere()
      if (change && changes === 'the text') {
        // Newer than what was there before. That stays as well if the server never had it.
        expect(notes).toHaveLength(1)
        expect(notes[0].body).toContain('dari laptop')
        if (!isStored) expect(notes[0].body).not.toContain(TEXT)
        if (!isStored && before === 'a text that waits') expect(notes[0].body).toContain('menunggu')
      } else expect(notes.map(({ body }) => body)).toEqual(wanted)
      // Together with another text of the laptop, it cannot always be told who has made it public. Then
      // it is private; and a new note that is not wanted any more stays as the laptop has left it.
      const isUnclear = change !== undefined && changes === 'the text'
      if (target.kind !== 'highlight' && notes.length > 0) {
        const seen = isStored ? isPublic : wasPublic
        if (change && (changes === 'who sees it' || wanted.length === 0))
          expect(notes[0].is_public).toBe(change.is_public)
        else if (!isUnclear || !seen) expect(notes[0].is_public).toBe(seen)
      }
      expect(waiting()).toEqual([])
      if (!isStored) expect(late).toEqual([])
    }
    reconnect()
    backend.loseAnswers(false)
    await store.retryUnsaved(true)
    await quiet()
    check()
    await reopened()
    check()
  })

  it.each(['boleh', undefined])('does not put back what is still to be deleted (typed since: %s)', async (next) => {
    const tab = await open()
    const [key] = tab.store.addHighlights([words(1)], 'yellow')
    await settle()
    const release = await saveAndErase(tab, { kind: 'highlight', key }, 1, 'dibuang')
    lose()
    release()
    await settle()
    // The highlight has another key now, and what is to be deleted is not shown.
    onlineManager.setOnline(true)
    backend.failWhen(({ method }) => method !== 'GET')
    const { store, view } = await open()
    expect(view().highlights).toMatchObject([{ note: null }])
    const target = { kind: 'highlight', key: view().highlights[0].key } as const
    expect(target.key).not.toBe(key)
    backend.failWhen(null)
    const answer = backend.holdAnswers()
    store.putDraft({ target, body: 'rahasia', is_public: false, page: 1 })
    const result = store.saveNote(target, 'rahasia', false)
    await settle()
    // It waits for that, as the user is told.
    if (next) await store.saveNote(target, next, false)
    else store.removeHighlightNote(target.key)
    answer()
    expect(await result).toBe('kept')
    await settle()
    await reopened()
    expect(notesThere()).toMatchObject(next ? [{ body: next }] : [])
    expect(notesThere()).toHaveLength(next ? 1 : 0)
    expect(waiting()).toEqual([])
  })

  it.each(NOTES)('is not called saved when another tab takes it back: %s', async (_, make) => {
    const { target, page, left } = make()
    const [tab, other] = [await open(), await open()]
    const release = backend.holdAnswers()
    const result = save(target, page, true)(tab, 'rahasia')
    await settle()
    lose()
    other.store.dropDraft(target)
    release()
    expect(await result).toBe('withdrawn')
    await reopened()
    expect(notesThere()).toMatchObject(left)
    expect(notesThere()).toHaveLength(left.length)
    expect(waiting()).toEqual([])
  })

  it.each([
    [{ is_public: false }, { body: 'lama', is_public: false }],
    [{ body: 'dari laptop' }, { body: 'dari laptop', is_public: true }],
  ])('what the laptop does after putting it back has lost its answer stays: %j', async (change, there) => {
    const note = backend.addNote(null, 'lama', 4, true)
    const target = { kind: 'note', id: note.id } as const
    const tab = await open()
    const release = await saveAndErase(tab, target, 4, 'rahasia')
    lose()
    release()
    await settle()
    // It is put back, but nobody hears so.
    let hasLeft = false
    backend.onRequest = (_, body) => void (hasLeft ||= body !== null)
    onlineManager.setOnline(true)
    backend.failWhen(({ method }) => method === 'GET' && hasLeft)
    backend.loseAnswers(true)
    await tab.store.retryUnsaved(true)
    expect(backend.data.page_notes).toMatchObject([{ body: 'lama', is_public: true }])
    Object.assign(note, change)
    await reopened()
    expect(backend.data.page_notes).toMatchObject([there])
    expect(waiting()).toEqual([])
  })

  it.each([false, true])('the label of a bookmark is not sent (the bookmark is new: %s)', async (isNew) => {
    if (!isNew) laptop.bookmark(5, 'lama')
    const { store, view } = await open()
    const release = backend.holdAnswers()
    if (isNew) store.addBookmark(5)
    else store.setBookmarkLabel(5, 'pertama')
    await settle()
    store.setBookmarkLabel(5, 'rahasia')
    store.setBookmarkLabel(5, '')
    release()
    await settle()
    await settle()
    expect(sent.join()).not.toContain('rahasia')
    expect(backend.data.bookmarks).toMatchObject([{ page: 5, label: '' }])
    expect(view().bookmarks).toMatchObject([{ page: 5, label: '' }])
    expect(waiting()).toEqual([])
  })

  it('the label that a new bookmark was to get is not sent after it was changed', async () => {
    const { store } = await open()
    lose()
    store.addBookmark(5, 'rahasia')
    reconnect()
    const release = backend.holdAnswers()
    void store.retryUnsaved(true)
    await settle()
    store.setBookmarkLabel(5, '')
    release()
    await settle()
    await store.retryUnsaved(true)
    expect(sent.join()).not.toContain('rahasia')
    expect(backend.data.bookmarks).toMatchObject([{ page: 5, label: '' }])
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
/** And the user may throw a text away right after saving it, while that is waiting or on its way. */
const DROPPING = 25
const RUNS = [
  ...Array.from({ length: 60 }, (_, index) => [index + 1, 16, SAVING] as const),
  ...Array.from({ length: 60 }, (_, index) => [index + 1, 16, TYPING] as const),
  ...Array.from({ length: 20 }, (_, index) => [index + 1001, 44, TYPING] as const),
  ...Array.from({ length: 30 }, (_, index) => [index + 1, 16, DELETING] as const),
  ...Array.from({ length: 20 }, (_, index) => [index + 1001, 44, DELETING] as const),
  ...Array.from({ length: 30 }, (_, index) => [index + 1, 16, DROPPING] as const),
  ...Array.from({ length: 20 }, (_, index) => [index + 1001, 44, DROPPING] as const),
  // Have found something.
  [532, 44, DELETING] as const,
  [5186, 44, SAVING] as const,
  [2001509, 44, DELETING] as const,
  [303189, 44, SAVING] as const,
  [104380, 16, SAVING] as const,
  ...[2017, 3059].map((seed) => [seed, 16, DROPPING] as const),
  ...[3002, 4014, 4040].map((seed) => [seed, 44, DROPPING] as const),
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
  const leaked: string[] = []
  /**
   * What a note said before the change to it was thrown away: that is sent again. The laptop may have
   * written the same as was thrown away here, and of two drafts for one highlight the first may have
   * become its note. That one still has to go in the end.
   */
  const restored = new Set<string>()
  /** The user was told that these are not saved. */
  const failed = new Set<string>()
  /** Of those that were thrown away, what was not sent before that. */
  const unsent = new Set<string>()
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
  backend.onRequest = (_, body) => {
    if (body) sent.push(JSON.stringify(body))
    for (const text of unsent) if (JSON.stringify(body).includes(text)) leaked.push(text)
  }
  /** Of the laptop, until the user of the phone deletes or changes exactly that. */
  const theirs = new Map<
    number,
    { quote?: string; label?: string; body?: string; isPublic?: boolean }
  >()
  /** Both devices may have the same text: then it is allowed to stay. */
  const onLaptop: string[] = []
  let last: string[] = []
  /** By page, what the user has called a bookmark. It is there in the end, or the user was told. */
  const labels = new Map<number, { label: string; since: number }>()
  const told: string[] = []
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
      removed.has(id) || (actions >= DELETING && id > 0 && (id === made || !isOnServer(id)))
    const uncertain = all.filter(({ id, body }) => body === note.body && id !== note.id && isLeaving(id))
    if (note.id > 0) removed.add(note.id)
    // The note of a highlight that the laptop has deleted is not shown, but still waits.
    const isElsewhere =
      actions >= DELETING &&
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
      if (!restored.has(text)) expect(sent.join(), `sent ${text} again: ${said}`).not.toContain(`"${text}"`)
    expect(leaked, `sent after it was thrown away: ${said}`).toEqual([])
    expect(seenByOthers(), `seen: ${said}`).not.toContain(EMPTY)
    /** Thrown away while it was on its way, and still to be replaced by what was there before. */
    const isLeaving = (body?: string) => when !== 'in the end' && thrown.has(body ?? '')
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
        if (item.body && !isLeaving(now!.note?.body))
          expect(now!.note?.body, label).toContain(item.body)
      } else {
        const now = page_notes.find((other) => other.id === id)
        if (!isLeaving(now?.body))
          expect([now?.body, now?.is_public], label).toEqual([item.body, item.isPublic])
      }
    }
  }

  /** Nothing gets lost during this step. */
  let isSteady = false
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
      if (result === 'failed') failed.add(text)
      return `${JSON.stringify(target)} = ${text} ${result}`
    }
    /** The sheet is still open, so the text can be erased, and another one typed. */
    const saveAndDrop = async (): Promise<string> => {
      if (!onlineManager.isOnline()) return '-' // then the sheet is closed at once
      let kind = roll(5)
      const bookmark = one(bookmarks)
      if (kind === 0 && bookmark) {
        store.setBookmarkLabel(bookmark.page, text)
        unsent.add(text)
        store.setBookmarkLabel(bookmark.page, bookmark.label)
        return `label ${bookmark.page} ${text}, and back`
      }
      let item = one(highlights)
      let pageNote = kind === 3 ? one(pageNotes) : undefined
      // One whose text still waits to be sent, and then perhaps this one cannot be sent either.
      const isWaiting = (name: string) => store.drafts.get(name)?.auto
      const kept = roll(2)
        ? one([
            ...highlights.filter(({ key }) => isWaiting(key)),
            ...pageNotes.filter(({ id, target }) => target ?? isWaiting(`n${id}`)),
          ])
        : undefined
      if (kept) {
        if ('quote' in kept) [kind, item, pageNote] = [2, kept, undefined]
        else [kind, pageNote] = [3, kept]
        if (roll(2)) {
          isSteady = false
          backend.failWhen(() => true)
        }
      }
      const free = one([1, 2, 3].filter((n) => !highlights.some(({ quote }) => quote === `kutipan ${n}`)))
      let page = 4 + roll(2)
      let target: NoteTarget
      if (kind === 1 && free) {
        // Its highlight is still being saved.
        const { quote } = words((page = free))
        thrown.delete(quote)
        gone.delete(quote)
        wanted.add(quote)
        target = { kind: 'highlight', key: store.addHighlights([words(free)], 'red')[0] }
      } else if (kind <= 2 && item) {
        page = item.page
        target = { kind: 'highlight', key: item.key }
        // It may be made again for the text, also when that is thrown away then.
        gone.delete(item.quote)
      } else if (pageNote) {
        page = pageNote.page
        target = pageNote.target ?? { kind: 'note', id: pageNote.id }
      } else target = store.newPageNote(page)
      const name =
        target.kind === 'highlight'
          ? target.key
          : target.kind === 'note'
            ? `n${target.id}`
            : target.draft!
      const before = store.drafts.get(name)
      // It waits after all, but is still in the field.
      const typed = before?.auto && !failed.has(before.body) ? before.edit : before
      if (typed) replace(typed.body)
      const isPublic = target.kind !== 'highlight' && roll(2) === 1
      store.putDraft({ target, body: text, is_public: isPublic, page })
      // Another tab may be saving the same note.
      let release = () => {}
      const isHeld = roll(3) === 0
      if (isHeld)
        void locks.request(
          `agam.lock.annotations.${USER.id}.${BOOK}.note.${name}`,
          () => new Promise<void>((resolve) => (release = resolve)),
        )
      // Or the server has the text already, but not the user its answer.
      else if (roll(2)) release = backend.holdAnswers()
      let result: string | undefined
      const saving = store.saveNote(target, text, isPublic).then(
        (value) => (result = value),
        () => {
          result = 'failed'
          failed.add(text)
        },
      )
      /** As for any note that is saved. */
      const isSaved = () => {
        wanted.add(text)
        if (pageNote) {
          replace(pageNote.body)
          touchNote(pageNote)
          if (!pageNote.target) theirs.delete(pageNote.id)
        } else if (target.kind === 'highlight' && target.key === item?.key) {
          if (item.note) replace(item.note.body)
          touches(item.quote)
        }
      }
      const time = roll(3) * roll(8)
      await settle(time)
      const said = `${JSON.stringify(target)} = ${text} (${time} ms, held: ${isHeld})`
      const draft = store.drafts.get(name)
      if (result || !draft) {
        // Nothing is to be thrown away any more: it was saved.
        release()
        await saving
        isSaved()
        if (result !== ('failed' as string) || roll(3) === 0) return `${said} ${result}`
        // It is still in the field, and is erased there.
        const now = store.drafts.get(name)
        if (!now) return `${said} ${result}`
        if (now.auto) {
          store.dropDraft(target)
          throwAway(text)
        } else drop(now)
        return `${said} ${result}, then thrown away`
      }
      if (isHeld) unsent.add(text)
      if (draft.auto) {
        store.dropDraft(target)
        throwAway(text)
      } else drop(draft)
      const again = roll(3) === 0 ? `t${++count}.` : undefined
      if (again) {
        // Of the same note: it stands for that one if the highlight is gone.
        if (draft.auto) replace(store.drafts.get(name)!.body)
        store.putDraft({ target, body: again, is_public: isPublic, page })
        wanted.add(again)
      }
      if (isSteady) backend.delayWhen(null)
      release()
      await saving
      if (isSteady && result === ('withdrawn' as string)) {
        do await settle(3)
        while (store.isBusy)
        expect(everything(), `${said} stays: ${trace.join('\n')}`).not.toContain(`"${text}"`)
      }
      if (result === ('saved' as string)) {
        // Only when it was joined with a text of the laptop, which must not go with it.
        const { highlights, page_notes } = backend.data
        const notes = [...page_notes, ...highlights.flatMap(({ note }) => note ?? [])]
        const joined = notes.filter(({ body }) => body.includes(text) && body !== text)
        expect(joined, `${said}: ${trace.join('\n')}\n${everything()}`).not.toEqual([])
        thrown.delete(text)
        isSaved()
      }
      return `${said} ${result}, thrown away, then ${again}`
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
    const drop = (draft: NoteDraft) => {
      if (draft.sent && draft.base) restored.add(draft.base.body)
      // After opening the app again, its highlight has another key. If it shows the text, that did arrive.
      const keys =
        draft.target.kind === 'highlight' ? [draft.target.key, `h${draft.highlight_id}`] : []
      const { note } = highlights.find(({ key }) => keys.includes(key)) ?? {}
      const others = pageNotes.filter(({ target }) => !target)
      // Of two with the same text, one may still have to go with a draft that was dropped before.
      const going = Object.values(store.changes.snapshot()).flatMap((change) =>
        change.kind === 'discard-note' ? (change.draft.attempt?.sent ?? []) : [],
      )
      const textOf = (id: number) => backend.data.page_notes.find((other) => other.id === id)?.body
      const there = others.filter(({ id }) => backend.data.page_notes.some((other) => other.id === id))
      for (const { id, body } of there) {
        const leaving = going.filter((old) => old.body === body).length
        if (leaving === 0) shown.add(id)
        else {
          // Not one that is shown with an older text than it has there.
          const same = there.filter((other) => other.body === body && textOf(other.id) === body)
          owed.set(body, same.length)
        }
      }
      store.dropDraft(draft.target)
      if (note?.body === draft.body) {
        // The laptop has deleted it, which is not known here yet.
        if (!isOnServer(note.id)) replace(draft.body)
        return '-'
      }
      // Of what was sent before, only what is not shown goes with it.
      const texts = [draft.body, ...(draft.attempt?.sent ?? []).map(({ body }) => body)]
      for (const old of new Set(texts)) {
        if (!others.some(({ body }) => body === old) && note?.body !== old) throwAway(old)
        else replace(old)
      }
      return `drop ${draft.body}`
    }
    if (action >= DELETING) return saveAndDrop()
    if (action === 10 || action >= 16) {
      const draft = one(Object.values(store.drafts.snapshot()).filter(({ auto }) => !auto))
      return draft ? drop(draft) : '-'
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
    labels.delete(page)
    if (roll(2)) {
      store.removeBookmark(page)
      return `no bookmark ${page} (${old.label})`
    }
    store.setBookmarkLabel(page, text)
    labels.set(page, { label: text, since: told.length })
    return `label ${page} ${text}`
  }

  function other(): string {
    const { bookmarks, highlights } = backend.data
    const text = `L${++count}.`
    const action = roll(actions >= DELETING ? 7 : 4)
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
      if (label || !isDeleting) theirs.set(id, { label })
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
        ({ body, target, attempt, auto, base }) =>
          // Not if this phone has seen that it had arrived, and only sends it once more.
          (body === note.body && !(auto && base?.body === body)) ||
          (auto && target.kind === 'note' && target.id === note.id) ||
          // One that is shown as a note of its own may have been changed since: that text is not here.
          (backend.madeWith('/api/notes', attempt?.idem) === note.id &&
            (auto || attempt?.sent?.some((old) => old.body === note.body))),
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
    if (labels.get(item.page)?.label === item.label) labels.delete(item.page)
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
    const isLosing = !isOffline && roll(5) === 0
    backend.loseAnswers(isLosing)
    isSteady = !isOffline && breaks !== 0 && !isLosing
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
    told.push(...notices.map(({ text }) => text))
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
  told.push(...notices.map(({ text }) => text))
  checkClaims(told, `${said}\n${told.join('\n')}`)
  for (const [page, { label, since }] of labels) {
    if (backend.data.bookmarks.some((other) => other.page === page && other.label === label)) continue
    const isTold = told.slice(since).some(
      (text) =>
        text.includes(`“${label}” tidak dipakai`) ||
        text.includes(`Bookmark halaman ${page} yang Anda ubah`) ||
        text.startsWith('Bookmark ini sudah dihapus'),
    )
    expect(isTold, `label ${label} is gone: ${said}\n${told.join('\n')}`).toBe(true)
  }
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
    if (!onLaptop.includes(text))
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

/** Only bookmarks, whose labels the laptop changes as well: see `isTheirLabel` in the store. */
const LABELS = [
  ...Array.from({ length: 60 }, (_, index) => [index + 1, 16] as const),
  ...Array.from({ length: 30 }, (_, index) => [index + 1001, 44] as const),
  // Have found something.
  [679, 16] as const,
  [1062, 44] as const,
]
/** What is said to be of another device has to be. The laptop gives its labels an L. */
const checkClaims = (told: readonly string[], said: string) => {
  for (const text of told)
    for (const [, label] of text.matchAll(/sudah berlabel “(.*?)” dari perangkat lain/g))
      expect(label, said).toMatch(/^L/)
}
it.each(LABELS)('labels of bookmarks on two devices, in any order (%i, %i steps)', async (seed, steps) => {
  const roll = dice(seed * 7919)
  let tab = await open()
  const trace: string[] = []
  const told: string[] = []
  /** By page: the label of the laptop, until the phone has shown it. Then the user may change it. */
  const theirs = new Map<number, string>()
  /** By page: what the user has typed last. */
  const typed = new Map<number, { label: string; since: number }>()
  const onServer = (page: number) => backend.data.bookmarks.find((other) => other.page === page)
  const onPhone = (page: number) => tab.view().bookmarks.find((other) => other.page === page)
  const check = (when: string) => {
    for (const [page, label] of theirs)
      expect(onServer(page)?.label, `${when}, page ${page}\n${trace.join('\n')}`).toBe(label)
  }

  function phone(page: number, text: string): string {
    const { store } = tab
    const shown = onPhone(page)
    if (shown && shown.label === theirs.get(page)) theirs.delete(page)
    // Without anything that waits, a change goes straight to the bookmark that is shown (not AB-065).
    if (onlineManager.isOnline() && !store.changes.get(`bookmark.b${page}`) && shown?.id === onServer(page)?.id)
      theirs.delete(page)
    const action = roll(4)
    typed.delete(page)
    if (!shown) {
      const label = action > 1 ? text : ''
      store.addBookmark(page, label)
      if (label) typed.set(page, { label, since: told.length })
      return `bookmark ${page} ${label}`
    }
    if (action === 0) {
      store.removeBookmark(page)
      return `no bookmark ${page}`
    }
    const label = action === 1 ? '' : text
    store.setBookmarkLabel(page, label)
    if (label) typed.set(page, { label, since: told.length })
    return `label ${page} ${label}`
  }

  function other(page: number, text: string): string {
    const now = onServer(page)
    const label = roll(4) ? text : ''
    // What the user has typed has arrived, and the laptop does something else with it.
    if (now && typed.get(page)?.label === now.label) typed.delete(page)
    const make = () => {
      laptop.bookmark(page, label)
      theirs.delete(page)
      if (label) theirs.set(page, label)
      return `laptop: ${page} ${label}`
    }
    if (!now) return make()
    if (roll(2)) {
      now.label = label
      theirs.delete(page)
      if (label) theirs.set(page, label)
      return `laptop: label ${page} ${label}`
    }
    backend.data.bookmarks = backend.data.bookmarks.filter((item) => item !== now)
    theirs.delete(page)
    return roll(2) ? `laptop: another ${make()}` : `laptop: no bookmark ${page}`
  }

  for (let step = 0; step < steps; step++) {
    const isOffline = roll(2) === 0
    onlineManager.setOnline(!isOffline)
    const breaks = !isOffline && roll(3) === 0
    backend.failWhen(isOffline ? () => true : breaks ? () => roll(3) === 0 : null)
    backend.loseAnswers(!isOffline && roll(4) === 0)
    backend.delayWhen(() => roll(5) === 0)
    const page = 5 + roll(2)
    const kind = roll(10)
    notices = []
    if (kind < 5) trace.push(`${isOffline ? 'offline ' : ''}${phone(page, `t${step}.`)}`)
    else if (kind < 8) trace.push(other(page, `L${step}.`))
    else if (kind === 8) {
      trace.push('arrive')
      backend.arriveAll()
    } else {
      backend.failWhen(null)
      trace.push('open')
      // The old one is closed. Here it would go on, and the new one does not hear of what it sends.
      do await settle(4)
      while (tab.store.isBusy)
      await Promise.all(held.values())
      tab = await open()
      await tab.store.retryUnsaved(true)
    }
    do await settle(3)
    while (tab.store.isBusy)
    told.push(...notices.map(({ text }) => text))
    check(`after step ${step}`)
  }
  reconnect()
  backend.loseAnswers(false)
  backend.delayWhen(null)
  notices = []
  tab = await open()
  for (let i = 0; i < 3; i++) await tab.store.retryUnsaved(true)
  backend.arriveAll()
  await tab.store.refresh()
  told.push(...notices.map(({ text }) => text))
  check('in the end')
  checkClaims(told, `${trace.join('\n')}\n${told.join('\n')}`)
  expect(waiting()).toEqual([])
  for (const [page, { label, since }] of typed) {
    if (onServer(page)?.label === label) continue
    const isTold = told.slice(since).some(
      (text) =>
        text.includes(`“${label}” tidak dipakai`) ||
        text.includes(`Bookmark halaman ${page} yang Anda ubah`) ||
        /^(Bookmark gagal|Bookmark ini sudah dihapus)/.test(text),
    )
    expect(isTold, `${label} is gone\n${trace.join('\n')}\n${told.join('\n')}`).toBe(true)
  }
})

/**
 * One note, two tabs of the phone and the laptop. The user does everything through the form, which
 * the rule in `AnnotationStore.write` is about: in the end the server has what it showed.
 */
const TABS = [
  ...Array.from({ length: 100 }, (_, index) => index + 1),
  // Have found something.
  ...[171, 582, 614, 634, 10036, 10111, 10322, 20014, 20018, 20093, 20256, 31114],
]
describe('the form in two tabs', () => {
  const leave: (() => void)[] = []
  afterEach(() => leave.splice(0).forEach((stop) => stop()))
  /** As in the reader: it listens to the other tab, and reads again when that is done with a text. */
  async function watch(): Promise<Tab> {
    const tab = await open()
    const { client, store } = tab
    const observer = new QueryObserver(client, {
      queryKey: store.queryKey,
      queryFn: () => store.load(),
      staleTime: Infinity,
      retry: false,
      networkMode: 'always',
    })
    const records = [store.drafts, store.changes, store.outbox]
    leave.push(...[observer, ...records].map((each) => each.subscribe(() => {})))
    return tab
  }
  beforeEach(() => {
    for (const name of ['setItem', 'removeItem'] as const) {
      const write = Storage.prototype[name] as (key: string, value?: string) => void
      vi.spyOn(Storage.prototype, name).mockImplementation(function (this: Storage, key: string, value?: string) {
        const change = { key, oldValue: this.getItem(key), newValue: value ?? null }
        write.call(this, key, value)
        if (change.oldValue === change.newValue) return
        setTimeout(() => window.dispatchEvent(new StorageEvent('storage', change)))
      })
    }
  })

  it.each(TABS)('bookmarks end as the user wanted, and nothing is said to be of another device (%i)', async (seed) => {
    const roll = dice(seed * 7919)
    laptop.bookmark(5, 'lama')
    const tabs = [await watch(), await watch()]
    const quiet = async () => {
      do await settle(4)
      while (tabs.some(({ store, client }) => store.isBusy || client.isFetching()))
    }
    const trace: string[] = []
    let label: string | null = 'lama'
    for (let step = 0; step < 6; step++) {
      const breaks = roll(5)
      let hasLeft = false
      backend.onRequest = ({ method }) => void (hasLeft ||= method !== 'GET')
      if (breaks === 0) lose()
      backend.loseAnswers(breaks === 1)
      if (breaks === 1) backend.failWhen(({ method }) => method === 'GET' && hasLeft)
      if (breaks === 2) backend.failWhen(({ method }) => method !== 'GET')
      const which = roll(2)
      const { store, view } = tabs[which]
      // The second one perhaps before the first is answered.
      for (let i = 0; i <= roll(2); i++) {
        const isShown = view().bookmarks.length > 0
        // Setting one that fails is given up, as the user is told.
        if (!isShown && breaks > 0 && breaks < 3) break
        const text = roll(3) ? `t${step}${i}.` : ''
        if (isShown && roll(3) === 0) {
          store.removeBookmark(5)
          label = null
        } else {
          if (isShown) store.setBookmarkLabel(5, text)
          else store.addBookmark(5, text)
          label = text
        }
        trace.push(`${which} ${label} (${breaks})`)
        await settle(roll(2) * roll(8))
      }
      await quiet()
      reconnect()
      backend.loseAnswers(false)
      // As in the test below: a tab that could not read again is another matter.
      for (const { client, store: each, reload } of tabs)
        if (client.getQueryState(each.queryKey)?.isInvalidated) await reload()
      await quiet()
      if (step < 5 && roll(2)) continue
      for (const { store: each } of tabs) await each.retryUnsaved(true)
      await quiet()
      const said = `${trace.join('\n')}\n${everything()}`
      const labels = label === null ? [] : [label]
      expect(backend.data.bookmarks.map((item) => item.label), said).toEqual(labels)
      for (const tab of tabs) expect(tab.view().bookmarks.map((item) => item.label), said).toEqual(labels)
      expect(waiting(), said).toEqual([])
    }
    expect(notices.map(({ text }) => text).join('\n'), trace.join('\n')).not.toContain('perangkat lain')
  })

  it.each(TABS)('ends with what it showed (%i)', async (seed) => {
    const roll = dice(seed * 7919)
    const isPage = roll(3) > 0
    if (!isPage) laptop.highlight(1, 'lama', true)
    const note = isPage
      ? backend.addNote(null, 'lama', 4, roll(2) === 1)
      : backend.data.highlights[0].note!
    const page = isPage ? 4 : 1
    const tabs = [await watch(), await watch()]
    const target: NoteTarget = isPage
      ? { kind: 'note', id: note.id }
      : { kind: 'highlight', key: tabs[0].view().highlights[0].key }
    const draftOf = target.kind === 'note' ? `n${note.id}` : tabs[0].view().highlights[0].key
    const quiet = async () => {
      do await settle(4)
      while (tabs.some(({ store, client }) => store.isBusy || client.isFetching()))
    }
    const trace: string[] = []
    let count = 0
    /** What the note must say. `isUnclear`: it cannot be told who has made it public, see `isUndone`. */
    const texts = new Set(['lama'])
    let isPublic = note.is_public
    let isUnclear = false
    const thrown = new Set<string>()
    const check = (when: string) => {
      const said = `${when}\n${trace.join('\n')}\n${everything()}`
      expect(waiting(), said).toEqual([])
      const now = isPage ? backend.data.page_notes[0] : backend.data.highlights[0].note!
      expect(backend.data.page_notes, said).toHaveLength(isPage ? 1 : 0)
      for (const text of texts) expect(now.body, said).toContain(text)
      for (const text of thrown) expect(now.body, `${text}: ${said}`).not.toContain(text)
      if (isPage && (!isUnclear || !isPublic)) expect(now.is_public, said).toBe(isPublic)
    }

    let isSeen = true
    /** Before what the user is doing now. */
    let isWaiting = false
    /** The laptop. What the phone saves without having seen it takes its place. */
    const change = () => {
      isSeen = false
      if (isPage && roll(2)) {
        note.is_public = !note.is_public
        isPublic = note.is_public
        isUnclear = false
        trace.push(`laptop: ${isPublic ? 'public' : 'private'}`)
      } else {
        const text = (note.body = `L${++count}.`)
        // What waits here is added to it, but not what is only put back.
        if (!isWaiting) texts.clear()
        texts.add(text)
        isUnclear = true
        trace.push(`laptop: ${text}`)
      }
    }

    for (let step = 0; step < 6; step++) {
      const tab = tabs[roll(2)]
      const { store } = tab
      const other = tabs[1 - tabs.indexOf(tab)]
      const shown = () => {
        const { highlights, pageNotes } = tab.view()
        const item = isPage ? pageNotes.find(({ id }) => id === note.id) : highlights[0].note
        return { body: item?.body ?? '', is_public: isPage ? (item?.is_public ?? false) : false }
      }
      const form = { ...shown(), ...(store.draftOf(target) as object | undefined) } as NoteDraft
      const text = `t${++count}.`
      const wants = isPage && roll(3) === 0 ? !form.is_public : isPage && form.is_public
      const write = (body: string, is_public = wants) =>
        store.write({ target, body, is_public, page }, shown())
      const isToggled = isPage && wants !== form.is_public
      const isSaved = () => {
        texts.clear()
        texts.add(text)
        // What only waited may be older than what the laptop has done.
        if (isToggled || !draft?.auto) isPublic = wants
      }
      const action = roll(8)
      const draft = store.drafts.snapshot()[draftOf]
      isWaiting = draft?.auto === true && !draft.isRestored
      if (action === 0) {
        lose()
        write(text)
        expect(await store.saveNote(target, text, wants)).toBe('kept')
        isSaved()
        trace.push(`${tabs.indexOf(tab)} offline ${text} ${wants}`)
        isWaiting = true
        if (roll(3) === 0) change()
      } else if (action === 1) {
        // What the user has seen of the laptop is not lost, and what only waits is joined with it.
        if (!store.draftOf(target)) change()
      } else if (action > 1) {
        const before = store.waitingText(target) ?? shown()
        const breaks = roll(4)
        let hasLeft = false
        backend.onRequest = (_, body) => void (hasLeft ||= body !== null)
        backend.loseAnswers(breaks === 1)
        if (breaks === 1) backend.failWhen(({ method }) => method === 'GET' && hasLeft)
        if (breaks === 2) backend.failWhen(({ method }) => method !== 'GET')
        const release = roll(2) ? backend.holdAnswers() : () => {}
        write(text)
        const saving = store.saveNote(target, text, wants).catch(() => 'failed')
        await settle(roll(3) * roll(8))
        const said = `${tabs.indexOf(tab)} ${text} ${wants} (${breaks}, waiting: ${isWaiting})`
        if (roll(3) === 0) {
          // Typed on, and undone.
          if (roll(2)) write(`${text} abc`)
          else if (isPage) write(text, !wants)
          write(text)
          release()
          const result = await saving
          trace.push(`${said} ${result}, typed and undone`)
          if (result !== 'failed' || store.draftOf(target)?.auto) isSaved()
          else {
            write('')
            thrown.add(text)
          }
        } else {
          let result: string | undefined
          void saving.then((value) => (result = value))
          await settle(0)
          const isDone = result !== undefined && result !== 'failed'
          if (!isDone && note.body === text && roll(3) === 0) change()
          const how = roll(4)
          if (how === 0 && store.draftOf(target) && !draft && result === undefined)
            other.store.dropDraft(target)
          else if (how <= 1) write('')
          else write(before.body, before.is_public)
          release()
          result = await saving
          trace.push(`${said} ${result}, erased (${how}, done: ${isDone})`)
          if (isDone) {
            isSaved()
            // Going back to what was there is another change, which is not saved.
            store.dropDraft(target)
          } else if (result !== 'saved') thrown.add(text)
          else {
            // Only when it was joined with a text of the laptop, which must not go with it.
            if (note.body !== text) expect(note.body, trace.join('\n')).toContain('L')
            isSaved()
          }
        }
      }
      // What was typed and not saved is another matter.
      if (store.hasTyped(target)) write('')
      store.close(target)
      await quiet()
      trace.push(`  ${JSON.stringify([note.body, note.is_public, isPublic, store.drafts.snapshot()])}`)
      reconnect()
      backend.loseAnswers(false)
      // Not in here: a tab that could not read again after the other one was done with a text. It shows,
      // and puts back, what was there before that.
      for (const { client, store: each, reload } of tabs)
        if (!isSeen || client.getQueryState(each.queryKey)?.isInvalidated) await reload()
      await quiet()
      isSeen = true
      if (step < 5 && roll(2)) continue
      for (const { store: each } of tabs) await each.retryUnsaved(true)
      await quiet()
      check(`after step ${step}`)
      if (note.body.includes('\n\n')) thrown.clear()
    }
  })
})
