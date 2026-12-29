import { onlineManager } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { toast } from '@/components/toast'
import { currentUserQuery, type User } from '@/features/auth/current-user'
import { bookQuery, type BookDetail } from '@/features/book/queries'
import { progressQueue } from '@/features/reader/progress/queue'
import { ANSWER_TIMEOUT, sendQueued } from '@/features/reader/progress/send'
import { localDay, readServerClock, serverNow } from '@/features/reader/progress/serverClock'
import { goneBooks, pendingTotal, readKey } from '@/lib/pending'
import { waitingReads } from '@/lib/read-pages'
import { addRead, forgetReads } from '@/lib/read-queue'
import { server } from '@/mocks/node'
import { transact } from './db'
import { dropOldPositions, dropPending, markGone, unsentText, useGoneBooks } from './gone'
import { beforeLeaving, finishLeaving, queueState, wipe } from './leave'
import {
  beginBook,
  booksOf,
  CHUNK_SIZE,
  findBook,
  isComplete,
  keepProgress,
  keptAnnotations,
  latestProgress,
  openFile,
  putCover,
  refresh,
  removeBook,
  removeUser,
  writeChunk,
} from './library'
import { savedIds } from './saved'
import { forgetBook, saveBook, saveStateOf, stopSaving } from './saver'
import { startSync } from './sync'

const [BUDI, SITI] = [1, 2]
const BOOK = 7
/** Two requests, and an end that is no whole chunk. */
const SIZE = 9.5 * CHUNK_SIZE

const file = new Uint8Array(SIZE).map((_, index) => (index * 31 + (index >> 12)) % 251)
const detail = (id = BOOK, change: Partial<BookDetail> = {}) =>
  ({
    id,
    title: `Buku ${id}`,
    authors: [],
    cover_url: null,
    page_count: 9,
    file_size_bytes: SIZE,
    file_sha256: 'a'.repeat(64),
    progress: null,
    ...change,
  }) as unknown as BookDetail

/** The books on the server. */
let books: Map<number, BookDetail>
/** First byte of each request for a file. */
let asked: number[]
/** What to do instead of answering the next requests for a file. */
let trouble: ((bytes: Uint8Array<ArrayBuffer>) => Response)[]
let positions: { book: number; page: number }[]
let highlights: Record<string, unknown>[]
/** What arrived, in this order. */
let arrived: string[]
/** Of the pages that were read. */
let readingStatus: number
const read = (user: number, book: number, ...pages: number[]) =>
  addRead(user, { day: localDay(), book, pages }, localDay())

const notFound = () =>
  HttpResponse.json({ error: { code: 'not_found', message: 'Tidak ada.' } }, { status: 404 })
const refusal = (status: number) => () => new HttpResponse(null, { status })
/** The connection breaks after this many bytes. */
const cutAfter = (count: number) => (bytes: Uint8Array<ArrayBuffer>) =>
  new HttpResponse(
    new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.slice(0, count))
        setTimeout(() => controller.error(new TypeError('gone')), 20)
      },
    }),
    { status: 206 },
  )

function signIn(id = BUDI) {
  const client = createQueryClient()
  client.setQueryData(currentUserQuery.queryKey, { id, display_name: `User ${id}` } as User)
  return client
}
let stops: (() => void)[] = []
const sync = (client = signIn()) => {
  const stop = startSync(client)
  stops.push(stop)
  return stop
}
const saved = (user = BUDI, id = BOOK) =>
  vi.waitFor(() => expect(savedIds(user).has(id)).toBe(true), { timeout: 10_000 })
async function save(user = BUDI, id = BOOK) {
  saveBook(signIn(user), user, id)
  await saved(user, id)
}
const readAll = async (user = BUDI, id = BOOK) => (await openFile(user, id))!.read(0, SIZE)
/** `toEqual` takes seconds for this many bytes. */
const expectWhole = async (user = BUDI, id = BOOK) =>
  expect(Buffer.compare(await readAll(user, id), file)).toBe(0)
const queueNote = (user: number, book: number, body: string) =>
  localStorage.setItem(
    `agam.reader.notes.${user}.${book}`,
    JSON.stringify({
      p1: { target: { kind: 'page', page: 3, draft: 'p1' }, page: 3, body, is_public: false, auto: true },
    }),
  )

/** Only since Safari 17.4, while the app runs on older ones. */
const { any } = AbortSignal
beforeAll(() => {
  Reflect.deleteProperty(AbortSignal, 'any')
  server.listen({ onUnhandledRequest: 'error' })
})
beforeEach(() => {
  books = new Map([BOOK, 8].map((id) => [id, detail(id)]))
  asked = []
  trouble = []
  positions = []
  highlights = []
  arrived = []
  readingStatus = 204
  server.use(
    http.get('*/api/achievements', () => {
      arrived.push('achievements')
      return HttpResponse.json({})
    }),
    http.post('*/api/reading', async ({ request }) => {
      const { book_id, pages } = (await request.json()) as { book_id: number; pages: number[] }
      arrived.push(`pages ${book_id}: ${pages.join()}`)
      return new HttpResponse(null, { status: readingStatus })
    }),
    http.get('*/api/books/:id', ({ params }) => {
      const book = books.get(Number(params.id))
      return book ? HttpResponse.json(book) : notFound()
    }),
    http.get('*/api/books/:id/annotations', ({ params }) =>
      books.has(Number(params.id))
        ? HttpResponse.json({ highlights, page_notes: [], bookmarks: [] })
        : notFound(),
    ),
    http.get('*/api/books/:id/progress', ({ params }) =>
      books.has(Number(params.id))
        ? HttpResponse.json({ book_id: Number(params.id), page: 1, client_updated_at: null })
        : notFound(),
    ),
    http.put('*/api/books/:id/progress', async ({ params, request }) => {
      const body = (await request.json()) as { page: number }
      const book = Number(params.id)
      if (!books.has(book)) return notFound()
      positions.push({ book, page: body.page })
      arrived.push(`position ${book}: ${body.page}`)
      return HttpResponse.json({ book_id: book, status: 'reading', applied: true, ...body })
    }),
    http.get('*/api/books/:id/file', ({ params, request }) => {
      if (!books.has(Number(params.id))) return notFound()
      const [, begin, end] = /bytes=(\d+)-(\d+)/.exec(request.headers.get('Range')!)!.map(Number)
      asked.push(begin)
      const bytes = file.slice(begin, end + 1)
      return (
        trouble.shift()?.(bytes) ??
        new HttpResponse(bytes, {
          status: 206,
          headers: { 'Content-Range': `bytes ${begin}-${end}/${SIZE}` },
        })
      )
    }),
  )
})
afterEach(async () => {
  stops.forEach((stop) => stop())
  stops = []
  onlineManager.setOnline(true)
  vi.restoreAllMocks()
  Reflect.deleteProperty(navigator, 'storage')
  for (const user of [BUDI, SITI]) {
    stopSaving(user)
    forgetReads(user)
    await removeUser(user)
  }
  localStorage.clear()
  server.resetHandlers()
})
afterAll(() => {
  AbortSignal.any = any
  server.close()
})

describe('saving a book', () => {
  it('keeps every byte, and reads any part of it', async () => {
    await save()
    await expectWhole()
    const local = (await openFile(BUDI, BOOK))!
    for (const [begin, end] of [
      [0, 10],
      [CHUNK_SIZE - 3, CHUNK_SIZE + 5],
      [SIZE - 7, SIZE],
    ])
      expect(await local.read(begin, end)).toEqual(file.slice(begin, end))
    expect(asked).toEqual([0, 8 * CHUNK_SIZE])
  })

  it('goes on after the last chunk when the connection breaks', async () => {
    trouble = [cutAfter(2.5 * CHUNK_SIZE)]
    await save()
    expect(asked.slice(0, 2)).toEqual([0, 2 * CHUNK_SIZE])
    await expectWhole()
  })

  it('goes on when the app was closed meanwhile', async () => {
    trouble = [cutAfter(3 * CHUNK_SIZE), () => new HttpResponse(new ReadableStream(), { status: 206 })]
    saveBook(signIn(), BUDI, BOOK)
    await vi.waitFor(() => expect(asked).toHaveLength(2), { timeout: 5000 })
    stopSaving(BUDI)
    expect(await openFile(BUDI, BOOK)).toBeNull()
    sync()
    await saved()
    expect(asked[2]).toBe(3 * CHUNK_SIZE)
    await expectWhole()
  })

  it('asks for a new address when the old one has expired', async () => {
    trouble = [cutAfter(CHUNK_SIZE), refusal(403)]
    await save()
    expect(asked.slice(0, 3)).toEqual([0, CHUNK_SIZE, CHUNK_SIZE])
    await expectWhole()
  })

  it('waits for the connection, then goes on by itself', async () => {
    trouble = [
      (bytes) => {
        onlineManager.setOnline(false)
        return cutAfter(CHUNK_SIZE)(bytes)
      },
    ]
    saveBook(signIn(), BUDI, BOOK)
    await vi.waitFor(async () =>
      expect((await findBook(BUDI, BOOK))?.received).toBe(CHUNK_SIZE),
    )
    await new Promise((resolve) => setTimeout(resolve, 100))
    // Looked at again, but still offline.
    document.dispatchEvent(new Event('visibilitychange'))
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(asked).toHaveLength(1)
    onlineManager.setOnline(true)
    window.dispatchEvent(new Event('online'))
    await saved()
    await expectWhole()
  })

  it('starts again when the file is another one', async () => {
    const old = await beginBook(BUDI, detail())
    await writeChunk(old, new ArrayBuffer(CHUNK_SIZE))
    books.set(BOOK, detail(BOOK, { file_sha256: 'b'.repeat(64) }))
    await save()
    expect(asked[0]).toBe(0)
    await expectWhole()
  })

  it('leaves nothing of it behind when the device is full, and keeps the other books', async () => {
    await save(BUDI, 8)
    const { put } = IDBObjectStore.prototype
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      value: unknown,
      key?: IDBValidKey,
    ) {
      if (this.name === 'chunks' && (key as number[])[2] === 4)
        throw new DOMException('full', 'QuotaExceededError')
      return put.call(this, value, key)
    })
    saveBook(signIn(), BUDI, BOOK)
    await vi.waitFor(() => expect(saveStateOf(BUDI, BOOK)).toMatchObject({ phase: 'failed' }))
    expect(saveStateOf(BUDI, BOOK)).toMatchObject({ message: expect.stringContaining('penuh') })
    await vi.waitFor(async () => {
      expect((await booksOf(BUDI)).map(({ id }) => id)).toEqual([8])
      expect(savedIds(BUDI).has(BOOK)).toBe(false)
    })
    const chunks = await transact<IDBValidKey[]>(['chunks'], 'readonly', (stores, done) => {
      const request = stores.chunks.getAllKeys()
      request.onsuccess = () => done(request.result)
    })
    expect(chunks.every((key) => (key as number[])[1] === 8)).toBe(true)
    await expectWhole(BUDI, 8)
  })

  it('does not begin when there is not enough room', async () => {
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: { estimate: () => Promise.resolve({ quota: 10 * CHUNK_SIZE, usage: 5 * CHUNK_SIZE }) },
    })
    const client = signIn()
    saveBook(client, BUDI, BOOK)
    await vi.waitFor(() =>
      expect(saveStateOf(BUDI, BOOK)).toMatchObject({
        message: expect.stringContaining('butuh 9,5 MB, sisanya 5 MB'),
      }),
    )
    expect(asked).toEqual([])
    expect(await booksOf(BUDI)).toEqual([])
  })

  it('can be cancelled', async () => {
    trouble = [cutAfter(2 * CHUNK_SIZE), () => new HttpResponse(new ReadableStream(), { status: 206 })]
    saveBook(signIn(), BUDI, BOOK)
    await vi.waitFor(() => expect(asked).toHaveLength(2), { timeout: 5000 })
    await forgetBook(BUDI, BOOK)
    expect(await booksOf(BUDI)).toEqual([])
  })

  it('is not started again by another tab that was waiting for its turn', async () => {
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: { request: (_: string, __: object, run: () => Promise<void>) => held.then(run) },
    })
    await beginBook(BUDI, detail())
    sync()
    await vi.waitFor(() => expect(saveStateOf(BUDI, BOOK)).toEqual({ phase: 'saving' }))
    // "Batal" where it was being saved.
    await removeBook(BUDI, BOOK)
    release()
    await vi.waitFor(() => expect(saveStateOf(BUDI, BOOK)).toBeUndefined())
    Reflect.deleteProperty(navigator, 'locks')
    expect(asked).toEqual([])
    expect(await booksOf(BUDI)).toEqual([])
  })

  it('is not started again when it was cancelled in another tab during a pause', async () => {
    trouble = [cutAfter(2 * CHUNK_SIZE)]
    saveBook(signIn(), BUDI, BOOK)
    await vi.waitFor(async () =>
      expect((await findBook(BUDI, BOOK))?.received).toBe(2 * CHUNK_SIZE),
    )
    await removeBook(BUDI, BOOK)
    await vi.waitFor(() => expect(saveStateOf(BUDI, BOOK)).toBeUndefined(), { timeout: 5000 })
    expect(asked).toEqual([0])
    expect(await booksOf(BUDI)).toEqual([])
  })

  it('leaves no cover behind when it was cancelled meanwhile', async () => {
    const cover = { type: 'image/png', data: new ArrayBuffer(4) }
    const covers = () =>
      transact<number>(['covers'], 'readonly', (stores, done) => {
        const request = stores.covers.count()
        request.onsuccess = () => done(request.result)
      })
    await beginBook(BUDI, detail())
    await putCover(BUDI, BOOK, cover)
    expect(await covers()).toBe(1)
    await removeBook(BUDI, BOOK)
    await putCover(BUDI, BOOK, cover)
    expect(await covers()).toBe(0)
  })

  it('is no longer complete when a part is lost, and gets only the rest again', async () => {
    await save()
    await transact<void>(['chunks'], 'readwrite', ({ chunks }) => void chunks.delete([BUDI, BOOK, 5]))
    await expect(readAll()).rejects.toThrow()
    expect(isComplete((await findBook(BUDI, BOOK))!)).toBe(false)
    asked = []
    sync()
    await saved()
    expect(asked[0]).toBe(5 * CHUNK_SIZE)
    await expectWhole()
  })
})

it('opens a book where it was read last, sent or not', async () => {
  await save()
  const at = (page: number, second: number) => ({
    page,
    percentage: page,
    client_updated_at: `2026-12-01T00:00:0${second}Z`,
  })
  const kept = async () => latestProgress((await findBook(BUDI, BOOK))!)
  expect(await kept()).toBeNull()
  progressQueue(BUDI).put(BOOK, at(4, 1))
  expect((await kept())?.page).toBe(4)
  const confirmed = (page: number, second: number) =>
    keepProgress(BUDI, BOOK, { book_id: BOOK, status: 'reading', updated_at: null, ...at(page, second) })
  await confirmed(9, 3)
  expect((await kept())?.page).toBe(9)
  await confirmed(2, 2)
  expect((await kept())?.page).toBe(9)
})

describe('storage that is slow or fails', () => {
  const DAMAGED = new Error('rusak')
  const failList = () =>
    vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(() => {
      throw DAMAGED
    })
  /** A transaction that never ends, for these stores only. */
  function stall(name: string) {
    const { transaction } = IDBDatabase.prototype
    return vi
      .spyOn(IDBDatabase.prototype, 'transaction')
      .mockImplementation(function (this: IDBDatabase, names, mode) {
        if (![names].flat().includes(name)) return transaction.call(this, names, mode)
        return { objectStore: () => ({ get: () => ({}), getAll: () => ({}) }) } as never
      })
  }

  it('does not count the time in which the app was frozen', async () => {
    await booksOf(BUDI)
    const reading = transact<number>(
      ['books'],
      'readonly',
      (stores, done) => {
        const request = stores.books.count()
        request.onsuccess = () => done(request.result)
      },
      300,
    )
    await Promise.resolve()
    // Nothing runs meanwhile, neither timers nor the answer.
    for (const end = Date.now() + 2500; Date.now() < end; );
    expect(await reading).toBe(0)
  })

  it('has saved a book, although the list cannot be read again', async () => {
    const failing = failList()
    await save()
    await vi.waitFor(() => expect(saveStateOf(BUDI, BOOK)).toBeUndefined())
    failing.mockRestore()
    await expectWhole()
  })

  it('adds the book to a list that was read before', async () => {
    await save(BUDI, 8)
    const failing = failList()
    await save()
    expect([...savedIds(BUDI)].sort()).toEqual([BOOK, 8])
    failing.mockRestore()
  })

  it('has removed a book, although the list cannot be read again', async () => {
    await save()
    await save(BUDI, 8)
    const failing = failList()
    await forgetBook(BUDI, BOOK)
    expect([...savedIds(BUDI)]).toEqual([8])
    failing.mockRestore()
    expect((await booksOf(BUDI)).map(({ id }) => id)).toEqual([8])
  })

  it('opens it anew after it did not answer', async () => {
    await booksOf(BUDI)
    const stalled = stall('books')
    await expect(transact(['books'], 'readonly', () => {}, 300)).rejects.toThrow('tidak menjawab')
    stalled.mockRestore()
    const open = vi.spyOn(indexedDB, 'open')
    expect(await booksOf(BUDI)).toEqual([])
    expect(open).toHaveBeenCalledOnce()
  })

  it('keeps the new connection when an old one is closed late', async () => {
    const used: IDBDatabase[] = []
    const { transaction } = IDBDatabase.prototype
    vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, ...args) {
      used.push(this)
      return transaction.apply(this, args)
    })
    await booksOf(BUDI)
    const old = used.at(-1)!
    old.close()
    await booksOf(BUDI)
    expect(used.at(-1)).not.toBe(old)
    old.onclose!(new Event('close'))
    const open = vi.spyOn(indexedDB, 'open')
    await booksOf(BUDI)
    expect(open).not.toHaveBeenCalled()
  })

  it('does not wait forever for a cover', async () => {
    await beginBook(BUDI, detail(BOOK, { cover_url: '/sampul-macet' }))
    stall('covers')
    await expect(refresh(BUDI)).rejects.toThrow('tidak menjawab')
  }, 10_000)
})

describe('when the server can be reached', () => {
  it('sends what is waiting for books that nobody has opened, and gets what is new', async () => {
    await save()
    progressQueue(BUDI).put(BOOK, { page: 5, percentage: 50, client_updated_at: '2026-12-01T00:00:00Z' })
    progressQueue(BUDI).put(8, { page: 6, percentage: 50, client_updated_at: '2026-12-01T00:00:00Z' })
    books.set(BOOK, detail(BOOK, { title: 'Judul baru' }))
    highlights = [{ id: 1, page: 1, rects: [[0, 0, 1, 1]], quote: 'x', color: 'yellow', note: null }]
    sync()
    await vi.waitFor(async () => {
      expect(positions).toEqual([
        { book: BOOK, page: 5 },
        { book: 8, page: 6 },
      ])
      expect((await findBook(BUDI, BOOK))?.detail.title).toBe('Judul baru')
      expect((await keptAnnotations(BUDI, BOOK))?.highlights).toHaveLength(1)
    })
    expect(pendingTotal(BUDI)).toEqual({ changes: 0, drafts: 0 })
    expect((await findBook(BUDI, BOOK))?.detail.progress?.page).toBe(5)
  })

  it('says that a book is gone, and keeps what was written about it', async () => {
    const error = vi.spyOn(toast, 'error')
    await save()
    queueNote(BUDI, BOOK, 'Jangan hilang')
    books.delete(BOOK)
    sync()
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining('“Buku 7”')))
    expect(await booksOf(BUDI)).toEqual([])
    expect(goneBooks(BUDI)).toEqual(new Map([[BOOK, 'Buku 7']]))
    expect(unsentText(BUDI, BOOK)).toBe('Halaman 3\nJangan hilang')
    expect(pendingTotal(BUDI).changes).toBe(1)
    dropPending(BUDI, BOOK)
    expect(goneBooks(BUDI).size + pendingTotal(BUDI).changes).toBe(0)
  })

  it('sends what was kept when a private book is visible again', async () => {
    const notes: unknown[] = []
    server.use(
      http.post('*/api/notes', async ({ request }) => {
        const body = (await request.json()) as object
        notes.push(body)
        return HttpResponse.json({ id: 5, ...body }, { status: 201 })
      }),
    )
    const error = vi.spyOn(toast, 'error')
    await save()
    queueNote(BUDI, BOOK, 'Jangan hilang')
    const book = books.get(BOOK)!
    books.delete(BOOK)
    sync()
    await vi.waitFor(() => expect(goneBooks(BUDI).size).toBe(1))
    // Masih privat: tetap menunggu, tanpa mengatakannya lagi.
    window.dispatchEvent(new Event('online'))
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(goneBooks(BUDI).size).toBe(1)
    expect(error).toHaveBeenCalledTimes(1)
    books.set(BOOK, book)
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(pendingTotal(BUDI).changes).toBe(0))
    expect(goneBooks(BUDI).size).toBe(0)
    expect(notes).toMatchObject([{ book_id: BOOK, page: 3, body: 'Jangan hilang' }])
  })

  it('keeps where the user was in a book that became private, without counting it', async () => {
    const error = vi.spyOn(toast, 'error')
    await save()
    const yesterday = new Date(Date.now() - 86_400_000).toISOString()
    const position = { page: 5, percentage: 50, client_updated_at: yesterday }
    progressQueue(BUDI).put(BOOK, position)
    const book = books.get(BOOK)!
    books.delete(BOOK)
    const { result } = renderHook(() => useGoneBooks(BUDI))
    sync()
    await vi.waitFor(async () => expect(await booksOf(BUDI)).toEqual([]))
    expect(progressQueue(BUDI).get(BOOK)).toEqual(position)
    expect(pendingTotal(BUDI)).toEqual({ changes: 0, drafts: 0 })
    expect(result.current).toEqual([])
    expect(error).not.toHaveBeenCalled()
    // Buku lain yang dibuka mengirim semua yang menunggu.
    await expect(sendQueued(signIn(), BUDI, BOOK)).rejects.toMatchObject({ status: 404 })
    expect(positions).toEqual([])

    books.set(BOOK, book)
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(positions).toEqual([{ book: BOOK, page: 5 }]))
    await vi.waitFor(() => expect(progressQueue(BUDI).books()).toEqual([]))
    expect(goneBooks(BUDI).size).toBe(0)
  })

  it('lets go of a position after half a year without the book, but not of what was written', async () => {
    const agoDays = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
    const position = (days: number) => ({ page: 5, percentage: 50, client_updated_at: agoDays(days) })
    books.clear()
    const asks: number[] = []
    server.use(
      http.get('*/api/books/:id', ({ params }) => {
        asks.push(Number(params.id))
        return notFound()
      }),
    )
    progressQueue(BUDI).put(BOOK, position(190))
    progressQueue(BUDI).put(8, position(170))
    progressQueue(BUDI).put(9, position(190))
    queueNote(BUDI, 9, 'Masih penting')
    for (const id of [BOOK, 8, 9]) markGone(BUDI, id, `Buku ${id}`)
    sync()
    await vi.waitFor(() => expect(asks.toSorted()).toEqual([8, 9]))
    expect(progressQueue(BUDI).books()).toEqual([8])
    expect([...goneBooks(BUDI).keys()]).toEqual([8, 9])
    expect(unsentText(BUDI, 9)).toContain('Masih penting')
  })

  it.each([
    ['ahead', 200, 10, true],
    ['behind', -200, 190, false],
  ])('measures that half year with the clock of the server when this one is %s', async (_, ahead, age, isKept) => {
    const DAY = 86_400_000
    const clock = (days: number) =>
      readServerClock(
        new Response(null, { headers: { Date: new Date(Date.now() - days * DAY).toUTCString() } }),
        Date.now(),
      )
    books.clear()
    clock(ahead)
    try {
      const time = new Date(serverNow() - age * DAY).toISOString()
      progressQueue(BUDI).put(BOOK, { page: 5, percentage: 50, client_updated_at: time })
      markGone(BUDI, BOOK, 'Buku 7')
      dropOldPositions(BUDI)
      expect(progressQueue(BUDI).books()).toEqual(isKept ? [BOOK] : [])
      expect(goneBooks(BUDI).has(BOOK)).toBe(isKept)
    } finally {
      clock(0)
    }
  })

  it('counts only what was written, and lets go of the position when the user drops that', async () => {
    await save()
    queueNote(BUDI, BOOK, 'Buang saja')
    progressQueue(BUDI).put(BOOK, { page: 5, percentage: 50, client_updated_at: '2026-12-01T00:00:00Z' })
    books.delete(BOOK)
    const { result } = renderHook(() => useGoneBooks(BUDI))
    sync()
    // Hanya catatannya yang dihitung.
    await vi.waitFor(() => expect(result.current).toMatchObject([{ id: BOOK, changes: 1, drafts: 0 }]))
    act(() => dropPending(BUDI, BOOK))
    expect(result.current).toEqual([])
    expect(pendingTotal(BUDI)).toEqual({ changes: 0, drafts: 0 })
    expect(progressQueue(BUDI).get(BOOK)).toBeUndefined()
    expect(goneBooks(BUDI).size).toBe(0)
  })

  it('keeps a withdrawal for a book that became private, without showing or counting it', async () => {
    const error = vi.spyOn(toast, 'error')
    await save()
    const key = `agam.reader.changes.${BUDI}.${BOOK}`
    const entry = { page: 3, quote: 'dibuang', rects: [[0, 0, 1, 1]], color: 'red', is_public: false, tried: true, failed: false }
    localStorage.setItem(key, JSON.stringify({ 'discard.x': { kind: 'discard', entry } }))
    books.delete(BOOK)
    const { result } = renderHook(() => useGoneBooks(BUDI))
    sync()
    await vi.waitFor(async () => expect(await booksOf(BUDI)).toEqual([]))
    expect(goneBooks(BUDI).has(BOOK)).toBe(true)
    expect(result.current).toEqual([])
    expect(error).not.toHaveBeenCalled()
    expect(localStorage.getItem(key)).toContain('dibuang')
  })

  it('removes the copy of a book that became private as soon as the connection is back', async () => {
    await save()
    sync()
    // Baru saja dicocokkan dengan server.
    await vi.waitFor(async () => expect(await keptAnnotations(BUDI, BOOK)).toBeTruthy())
    await new Promise((resolve) => setTimeout(resolve, 100))
    books.delete(BOOK)
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(async () => expect(await booksOf(BUDI)).toEqual([]))
    expect(savedIds(BUDI).size).toBe(0)
  })

  it('lets go of a book as soon as opening it says that it is gone', async () => {
    await save()
    const client = signIn()
    client.setDefaultOptions({ queries: { retry: false } })
    sync(client)
    // What the synchronisation does at the start is not what this is about.
    await new Promise((resolve) => setTimeout(resolve, 300))
    const error = vi.spyOn(toast, 'error')
    const open = () => client.fetchQuery(bookQuery(BOOK)).catch(() => {})
    const settled = () => new Promise((resolve) => setTimeout(resolve, 100))

    // None of these says that the book was deleted.
    for (const answer of [
      () => HttpResponse.error(),
      () => HttpResponse.json({ error: { code: 'unauthorized', message: 'x' } }, { status: 401 }),
      () => new HttpResponse('<html>', { status: 404 }),
      () => new HttpResponse(null, { status: 502 }),
    ]) {
      server.use(http.get(`*/api/books/${BOOK}`, answer, { once: true }))
      await open()
      await settled()
      expect(savedIds(BUDI).has(BOOK)).toBe(true)
    }

    queueNote(BUDI, BOOK, 'Jangan hilang')
    books.delete(BOOK)
    await open()
    await vi.waitFor(() => expect(savedIds(BUDI).has(BOOK)).toBe(false))
    expect(await booksOf(BUDI)).toEqual([])
    expect(error).toHaveBeenCalledOnce()
    expect(unsentText(BUDI, BOOK)).toBe('Halaman 3\nJangan hilang')
  })

  it('gives up a book that was deleted before all of it was here', async () => {
    const info = vi.spyOn(toast, 'info')
    await beginBook(BUDI, detail())
    books.delete(BOOK)
    sync()
    await vi.waitFor(() => expect(info).toHaveBeenCalledWith(expect.stringContaining('“Buku 7”')))
    expect(await booksOf(BUDI)).toEqual([])
    expect(saveStateOf(BUDI, BOOK)).toBeUndefined()
  })

  it('sends what is waiting, although the storage for books is blocked', async () => {
    vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(() => {
      throw new Error('blocked')
    })
    const error = vi.spyOn(toast, 'error')
    const position = { percentage: 50, client_updated_at: '2026-12-01T00:00:00Z' }
    queueNote(BUDI, BOOK, 'Buku ini dihapus')
    books.delete(BOOK)
    progressQueue(BUDI).put(8, { ...position, page: 6 })
    sync()
    await vi.waitFor(() => expect(positions).toEqual([{ book: 8, page: 6 }]))
    expect(error).toHaveBeenCalledWith(expect.stringContaining('“Buku 7”'))
    expect(pendingTotal(BUDI).changes).toBe(1)
  })

  it('removes the books of another account, but not what it has not sent', async () => {
    await save()
    queueNote(BUDI, BOOK, 'Milik Budi')
    sync(signIn(SITI))
    await vi.waitFor(async () => expect(await booksOf(BUDI)).toEqual([]))
    expect(savedIds(BUDI).size).toBe(0)
    expect(pendingTotal(BUDI).changes).toBe(1)
    expect(pendingTotal(SITI).changes).toBe(0)
  })

  it('does nothing before the server has said who this is', async () => {
    await save()
    const client = createQueryClient()
    client.setQueryData(currentUserQuery.queryKey, { id: SITI, unverified: true } as User)
    sync(client)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(await booksOf(BUDI)).toHaveLength(1)
  })
})

describe('pages that were read', () => {
  const position = { page: 5, percentage: 50, client_updated_at: '2026-12-01T00:00:00Z' }

  it('are sent before the position, also of a book that is gone, and then counted again', async () => {
    await save()
    read(BUDI, BOOK, 4, 5)
    read(BUDI, 99, 1)
    progressQueue(BUDI).put(BOOK, position)
    sync()
    await vi.waitFor(() => expect(arrived.at(-1)).toBe('achievements'))
    expect(arrived).toEqual(['pages 7: 4,5', 'pages 99: 1', 'position 7: 5', 'achievements'])
    expect(goneBooks(BUDI).size).toBe(0)
    expect(pendingTotal(BUDI).changes).toBe(0)
  })

  it('do not hold up the rest when the server refuses to take them', async () => {
    readingStatus = 500
    read(BUDI, BOOK, 4)
    progressQueue(BUDI).put(BOOK, position)
    sync()
    await vi.waitFor(() => expect(positions).toHaveLength(1))
    expect(waitingReads(BUDI)).toHaveLength(1)
  })

  describe('without an answer', () => {
    let answer: () => void
    beforeEach(() => {
      const answered = new Promise<void>((resolve) => (answer = resolve))
      server.use(
        http.post('*/api/reading', async ({ request }) => {
          const { book_id, pages } = (await request.json()) as { book_id: number; pages: number[] }
          arrived.push(`pages ${book_id}: ${pages.join()}`)
          await answered
          return new HttpResponse(null, { status: 204 })
        }),
      )
      read(BUDI, BOOK, 4)
      progressQueue(BUDI).put(8, position)
    })
    afterEach(() => answer())

    it('hold up the rest for a few seconds only, and are sent once', async () => {
      sync()
      await vi.waitFor(() => expect(positions).toEqual([{ book: 8, page: 5 }]), { timeout: 6000 })
      expect(waitingReads(BUDI)).toHaveLength(1)
      // Again, while the first request still waits.
      document.dispatchEvent(new Event('visibilitychange'))
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(arrived).toEqual(['pages 7: 4', 'position 8: 5'])
      answer()
      await vi.waitFor(() => expect(arrived).toContain('achievements'))
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(arrived.filter((name) => name.startsWith('pages'))).toEqual(['pages 7: 4'])
      expect(pendingTotal(BUDI).changes).toBe(0)
    }, 15_000)

    it('are waited for before leaving when the answer comes after the rest was sent', async () => {
      const timer = setTimeout(answer, 5500)
      const leaving = beforeLeaving(signIn(), BUDI)
      await vi.waitFor(() => expect(positions).toEqual([{ book: 8, page: 5 }]), { timeout: 5000 })
      expect(waitingReads(BUDI)).toHaveLength(1)
      expect(await leaving).toMatchObject({ changes: 0 })
      expect(arrived).toEqual(['pages 7: 4', 'position 8: 5'])
      clearTimeout(timer)
    }, 15_000)

    it('are all that is counted as lost before leaving', async () => {
      expect(await beforeLeaving(signIn(), BUDI)).toMatchObject({ changes: 1 })
      expect(positions).toEqual([{ book: 8, page: 5 }])
      expect(waitingReads(BUDI)).toHaveLength(1)
    }, 15_000)
  })

  it('stay when the book is gone and the user drops what was written about it', async () => {
    readingStatus = 503
    queueNote(BUDI, BOOK, 'Buang')
    read(BUDI, BOOK, 4)
    books.delete(BOOK)
    sync()
    await vi.waitFor(() => expect(goneBooks(BUDI).has(BOOK)).toBe(true))
    dropPending(BUDI, BOOK)
    expect(waitingReads(BUDI)).toHaveLength(1)
  })

  it('of a book that is gone are sent, and do not keep it among the lost ones', async () => {
    readingStatus = 503
    books.delete(BOOK)
    const time = new Date(Date.now() - 190 * 86_400_000).toISOString()
    progressQueue(BUDI).put(BOOK, { ...position, client_updated_at: time })
    read(BUDI, BOOK, 4)
    markGone(BUDI, BOOK, 'Buku 7')
    sync()
    await vi.waitFor(() => expect(goneBooks(BUDI).size).toBe(0))
    expect(waitingReads(BUDI)).toHaveLength(1)
    readingStatus = 204
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(waitingReads(BUDI)).toEqual([]))
    expect(goneBooks(BUDI).size).toBe(0)
  })

  it('are sent once a minute while reading, without looking at all books', async () => {
    await save()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      sync()
      await new Promise((resolve) => setTimeout(resolve, 200))
      arrived = []
      const asks = vi.spyOn(IDBDatabase.prototype, 'transaction')
      read(BUDI, BOOK, 4)
      vi.advanceTimersByTime(59_000)
      read(BUDI, BOOK, 5)
      vi.advanceTimersByTime(1000)
      await vi.waitFor(() => expect(arrived).toEqual(['pages 7: 4,5', 'achievements']))
      vi.advanceTimersByTime(180_000)
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(arrived).toHaveLength(2)
      expect(asks).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('are sent before leaving, or counted as lost', async () => {
    read(BUDI, BOOK, 4, 5)
    read(BUDI, 8, 1)
    readingStatus = 503
    expect(await beforeLeaving(signIn(), BUDI)).toMatchObject({ changes: 2 })
    readingStatus = 204
    expect(await beforeLeaving(signIn(), BUDI)).toMatchObject({ changes: 0 })
    expect(arrived).not.toContain('achievements')
  })

  it('are removed with the account, and stay when they were read after the question', async () => {
    read(BUDI, BOOK, 4)
    read(SITI, BOOK, 4)
    const queue = queueState(BUDI)
    read(BUDI, BOOK, 5)
    await finishLeaving({ user: BUDI, queue })
    expect(waitingReads(BUDI)).toHaveLength(1)
    await finishLeaving({ user: BUDI, queue: queueState(BUDI) })
    // Not even by a check that was still to come.
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(localStorage.getItem(readKey(BUDI))).toBeNull()
    expect(waitingReads(SITI)).toHaveLength(1)
  })
})

describe('a request that gets no answer', () => {
  const position = { page: 5, percentage: 50, client_updated_at: '2026-12-01T00:00:00Z' }
  const { setTimeout: realTimeout } = globalThis
  /** The time that is given to it passes in no time. */
  function hurry(download = 600) {
    const short = (ms = 0) => (ms === ANSWER_TIMEOUT ? 300 : ms === 120_000 ? download : ms)
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number) =>
      realTimeout(run, short(ms))) as typeof setTimeout)
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController()
      realTimeout(() => controller.abort(new DOMException('', 'TimeoutError')), short(ms))
      return controller.signal
    })
  }
  // Which books were checked just now is known for as long as the page is open, so also from the last test.
  beforeEach(() => {
    const stop = startSync(createQueryClient())
    again()
    stop()
  })
  const never = () => new Promise<never>(() => {})
  const pause = (ms: number) => new Promise<void>((resolve) => void realTimeout(resolve, ms))
  const again = () => window.dispatchEvent(new Event('online'))
  const shown = () => document.dispatchEvent(new Event('visibilitychange'))
  const titleOf = async (id: number) => (await findBook(BUDI, id))?.detail.title
  const notesOf = async (id: number) =>
    (await keptAnnotations(BUDI, id))?.page_notes.map(({ body }) => body)
  /** The server keeps notes; `ways`: how long each question for them is on its way back. */
  function keepNotes(ways: number[], takes = 0) {
    const time = '2026-12-01T00:00:00Z'
    const notes: { id: number; body: string; page: number }[] = []
    const add = (note: object) => {
      const made = { id: notes.length + 1, book_id: BOOK, created_at: time, updated_at: time, ...note }
      notes.push(made as unknown as (typeof notes)[number])
      return made
    }
    const asks = vi.fn()
    server.use(
      http.post('*/api/notes', async ({ request }) => {
        const note = (await request.json()) as object
        await pause(takes)
        return HttpResponse.json(add(note), { status: 201 })
      }),
      http.get('*/api/books/:id/annotations', async ({ params }) => {
        const state = { highlights: [], page_notes: [...notes], bookmarks: [] }
        asks(Number(params.id))
        await pause(ways.shift() ?? 0)
        return HttpResponse.json(state)
      }),
    )
    return { add, asks }
  }

  it('does not lose a note that arrives while the copy of the book is renewed', async () => {
    await save()
    hurry(5000)
    // The note is on its way for longer than it is waited for, and the next answer is older than it.
    keepNotes([0, 1500], 500)
    queueNote(BUDI, BOOK, 'Catatan')
    sync()
    await vi.waitFor(async () => expect(await notesOf(BOOK)).toEqual(['Catatan']), { timeout: 3000 })
    await pause(2000)
    expect(await notesOf(BOOK)).toEqual(['Catatan'])
    expect(pendingTotal(BUDI).changes).toBe(0)
  }, 10_000)

  it('does not take an old answer for the copy that another tab has written meanwhile', async () => {
    await save()
    const { asks } = keepNotes([500])
    sync()
    await vi.waitFor(() => expect(asks).toHaveBeenCalledOnce())
    await pause(100)
    await transact<void>(['annotations'], 'readwrite', ({ annotations }) => {
      annotations.put({ page_notes: [{ body: 'Baru' }] }, [BUDI, BOOK])
    })
    await pause(800)
    expect(await notesOf(BOOK)).toEqual(['Baru'])
    // It was not renewed, so the next time comes before ten minutes have passed.
    shown()
    await vi.waitFor(() => expect(asks).toHaveBeenCalledTimes(2))
  })

  it('does not take an old answer for what this tab shows, also when it was changed back', async () => {
    await save()
    const { asks, add } = keepNotes([2000])
    const client = signIn()
    const show = (...bodies: string[]) =>
      client.setQueryData(['annotations', BUDI, BOOK], {
        highlights: [],
        page_notes: bodies.map((body) => ({ body })),
        bookmarks: [],
      })
    add({ body: 'Sementara', page: 1 })
    sync(client)
    await vi.waitFor(() => expect(asks).toHaveBeenCalledOnce())
    show('Sementara')
    await vi.waitFor(async () => expect(await notesOf(BOOK)).toEqual(['Sementara']))
    show()
    await vi.waitFor(async () => expect(await notesOf(BOOK)).toEqual([]))
    await pause(2000)
    expect(await notesOf(BOOK)).toEqual([])
  }, 10_000)

  it.each([
    ['during', 100],
    ['after', 1000],
  ])('asks again when a note of this device was sent by another tab %s the question', async (_, ms) => {
    await save()
    const { add, asks } = keepNotes([0, 500])
    // This tab gets nowhere with it.
    server.use(http.post('*/api/notes', () => new HttpResponse(null, { status: 503 })))
    queueNote(BUDI, BOOK, 'Baru')
    sync()
    await vi.waitFor(() => expect(asks).toHaveBeenCalledTimes(2), { timeout: 5000 })
    await pause(ms)
    add({ body: 'Baru', page: 3 })
    localStorage.removeItem(`agam.reader.notes.${BUDI}.${BOOK}`)
    await pause(1100 - ms)
    // Ten minutes have not passed.
    shown()
    await vi.waitFor(async () => expect(await notesOf(BOOK)).toEqual(['Baru']))
  }, 10_000)

  it('renews the copy right after something was sent, although it was checked just now', async () => {
    await save()
    const { asks } = keepNotes([])
    sync()
    await vi.waitFor(() => expect(asks).toHaveBeenCalledOnce())
    await pause(200)
    shown()
    await pause(200)
    expect(asks).toHaveBeenCalledOnce()
    books.set(BOOK, detail(BOOK, { title: 'Baru' }))
    progressQueue(BUDI).put(BOOK, position)
    shown()
    await vi.waitFor(async () => expect(await titleOf(BOOK)).toBe('Baru'))
    expect(asks).toHaveBeenCalledTimes(2)
  })

  describe('for the copies', () => {
    const cover = (name: string) => `${location.origin}/${name}`
    const coverOf = async (id: number) => {
      const stored = await transact<{ data: ArrayBuffer } | undefined>(
        ['covers'],
        'readonly',
        ({ covers }, done) => {
          const request = covers.get([BUDI, id])
          request.onsuccess = () => done(request.result as { data: ArrayBuffer } | undefined)
        },
      )
      return stored && new TextDecoder().decode(stored.data)
    }
    beforeEach(async () => {
      server.use(http.get('*/lama', () => HttpResponse.text('lama')))
      books.set(BOOK, detail(BOOK, { cover_url: cover('lama') }))
      await save(BUDI, BOOK)
      await save(BUDI, 8)
      expect(await coverOf(BOOK)).toBe('lama')
      hurry()
      books.set(BOOK, detail(BOOK, { title: 'Baru 7', cover_url: cover('macet') }))
      books.set(8, detail(8, { title: 'Baru 8', cover_url: cover('baru') }))
      highlights = [{ id: 3 }]
    })
    const isRenewed = async (id: number) => {
      expect(await titleOf(id)).toBe(`Baru ${id}`)
      expect((await keptAnnotations(BUDI, id))?.highlights).toEqual([{ id: 3 }])
    }

    it('a cover keeps the old one, and nothing else waits for it', async () => {
      const asks = vi.fn(never)
      server.use(
        http.get('*/macet', asks, { once: true }),
        http.get('*/macet', () => HttpResponse.text('akhirnya')),
        http.get('*/baru', () => HttpResponse.text('baru')),
      )
      sync()
      await vi.waitFor(() => expect(asks).toHaveBeenCalledOnce())
      await isRenewed(BOOK)
      await isRenewed(8)
      await vi.waitFor(async () => expect(await coverOf(8)).toBe('baru'), { timeout: 2000 })
      expect(await coverOf(BOOK)).toBe('lama')
      expect((await findBook(BUDI, BOOK))?.detail.cover_url).toBe(cover('lama'))
      again()
      await vi.waitFor(async () => expect(await coverOf(BOOK)).toBe('akhirnya'))
      expect((await findBook(BUDI, BOOK))?.detail.cover_url).toBe(cover('macet'))
    }, 15_000)

    it.each([404, 500])('a cover that is answered with %i keeps the old one', async (status) => {
      server.use(
        http.get('*/macet', () => new HttpResponse(null, { status })),
        http.get('*/baru', () => HttpResponse.text('baru')),
      )
      sync()
      await vi.waitFor(async () => expect(await coverOf(8)).toBe('baru'))
      expect(await coverOf(BOOK)).toBe('lama')
      expect((await findBook(BUDI, BOOK))?.detail.cover_url).toBe(cover('lama'))
    })

    it.each([
      ['another book', '*/api/books/8'],
      ['the annotations', '*/api/books/:id/annotations'],
    ])('a cover is fetched although the server fails for %s', async (_, address) => {
      server.use(
        http.get(address, () => new HttpResponse(null, { status: 503 })),
        http.get('*/macet', () => HttpResponse.text('baru')),
        http.get('*/baru', () => HttpResponse.text('baru')),
      )
      sync()
      await vi.waitFor(async () => expect(await coverOf(BOOK)).toBe('baru'))
    })

    it('the annotations of one book do not stop the others, nor the next time', async () => {
      const asks = vi.fn(never)
      server.use(http.get('*/api/books/7/annotations', asks, { once: true }))
      sync()
      await vi.waitFor(() => expect(asks).toHaveBeenCalledOnce())
      await vi.waitFor(() => isRenewed(8), { timeout: 2000 })
      expect(await titleOf(BOOK)).toBe('Baru 7')
      again()
      await vi.waitFor(() => isRenewed(BOOK))
    }, 15_000)

    it('is not waited for in every book when the server gives none at all', async () => {
      for (const id of [9, 10, 11]) {
        books.set(id, detail(id))
        await save(BUDI, id)
      }
      const [annotations, covers] = [vi.fn(never), vi.fn(never)]
      server.use(
        http.get('*/api/books/:id/annotations', annotations),
        http.get('*/diam-*', covers),
      )
      for (const id of books.keys()) books.set(id, detail(id, { cover_url: cover(`diam-${id}`) }))
      sync()
      await pause(3000)
      expect(annotations).toHaveBeenCalledTimes(2)
      expect(covers).toHaveBeenCalledTimes(1)
      // Those two had their turn: now others.
      server.use(
        http.get('*/api/books/:id/annotations', ({ params }) =>
          Number(params.id) < 9
            ? never()
            : HttpResponse.json({ highlights, page_notes: [], bookmarks: [] }),
        ),
      )
      shown()
      await vi.waitFor(async () =>
        expect((await keptAnnotations(BUDI, 11))?.highlights).toEqual([{ id: 3 }]),
      )
      await pause(2500)
      expect(covers).toHaveBeenCalledTimes(3)
    }, 25_000)
  })

  it.each([
    ['about the book', 'get', '*/api/books/7'],
    ['about its position', 'get', '*/api/books/7/progress'],
    ['with its position', 'put', '*/api/books/7/progress'],
  ] as const)('%s does not stop the next attempt', async (_, method, address) => {
    hurry()
    const asks = vi.fn(never)
    server.use(http[method](address, asks, { once: true }))
    progressQueue(BUDI).put(BOOK, position)
    progressQueue(BUDI).put(8, position)
    sync()
    await vi.waitFor(() => expect(asks).toHaveBeenCalledOnce())
    await pause(600)
    expect(positions).toEqual([])
    again()
    await vi.waitFor(() => expect(positions).toHaveLength(2))
    expect(pendingTotal(BUDI).changes).toBe(0)
  })

  it('with a note does not hold up the position in the next book', async () => {
    hurry()
    const asks = vi.fn(never)
    server.use(http.post('*/api/notes', asks))
    queueNote(BUDI, BOOK, 'Macet')
    progressQueue(BUDI).put(8, position)
    sync()
    await vi.waitFor(() => expect(asks).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(positions).toEqual([{ book: 8, page: 5 }]))
    expect(pendingTotal(BUDI).changes).toBe(1)
  })

  it('does not keep the user from leaving, and what waits is counted', async () => {
    server.use(http.put('*/api/books/7/progress', never, { once: true }))
    progressQueue(BUDI).put(BOOK, position)
    const startedAt = Date.now()
    expect(await beforeLeaving(signIn(), BUDI)).toMatchObject({ changes: 1 })
    expect(Date.now() - startedAt).toBeLessThan(9000)
    // The user stays, and tries again.
    expect(await beforeLeaving(signIn(), BUDI)).toMatchObject({ changes: 0 })
    expect(positions).toEqual([{ book: BOOK, page: 5 }])
  }, 20_000)
})

describe('leaving', () => {
  it('sends what it can, and counts the rest', async () => {
    await save()
    progressQueue(BUDI).put(BOOK, { page: 5, percentage: 50, client_updated_at: '2026-12-01T00:00:00Z' })
    queueNote(BUDI, 8, 'Tidak bisa dikirim')
    books.delete(8)
    expect(await beforeLeaving(signIn(), BUDI)).toEqual({ changes: 1, drafts: 0, books: 1 })
    expect(positions).toEqual([{ book: BOOK, page: 5 }])
  })

  it('counts the books also when they cannot be read', async () => {
    await save()
    const failing = vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(() => {
      throw new Error('rusak')
    })
    expect(await beforeLeaving(signIn(), BUDI)).toEqual({ changes: 0, drafts: 0, books: 1 })
    failing.mockRestore()
  })

  it('removes all of this account and nothing of another', async () => {
    await save()
    await save(SITI, 8)
    queueNote(BUDI, BOOK, 'x')
    queueNote(SITI, BOOK, 'y')
    progressQueue(BUDI).put(BOOK, { page: 5, percentage: 50, client_updated_at: '2026-12-01T00:00:00Z' })
    progressQueue(BUDI).setKnown(BOOK, { left: { page: 4, turn: 1 } })
    await wipe(BUDI)
    expect(await booksOf(BUDI)).toEqual([])
    expect(Object.keys(localStorage).filter((key) => /\.1(\.|$)/.test(key))).toEqual([])
    expect(await booksOf(SITI)).toHaveLength(1)
    expect(pendingTotal(SITI).changes).toBe(1)
  })

  it('is finished next time when the app was closed, without what was written since', async () => {
    await save()
    const failing = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(() => {
      throw new Error('closed')
    })
    await expect(wipe(BUDI)).rejects.toThrow()
    failing.mockRestore()
    expect(await booksOf(BUDI)).toHaveLength(1)
    // The same user is back.
    books.delete(BOOK)
    progressQueue(BUDI).put(8, { page: 5, percentage: 50, client_updated_at: '2026-12-01T00:00:00Z' })
    sync()
    await vi.waitFor(async () => {
      expect(await booksOf(BUDI)).toEqual([])
      expect(positions).toEqual([{ book: 8, page: 5 }])
    })
  })
})
