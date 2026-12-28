// The answers of the real server compared with api/dist/openapi.bundled.yaml: every operation with
// every documented success, and the documented errors from 400 to 429. There is one test for each
// operation in the contract, so a new one fails until it has an entry in CASES.
import { randomInt, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { APIRequestContext } from '@playwright/test'
import { stage } from '../harness/env.ts'
import { type Answer, documented, mismatches, type Operation, operations } from '../support/contract.ts'
import {
  type Book,
  createUser,
  json,
  sample,
  signIn,
  startUpload,
  unique,
  upload,
  type User,
} from '../support/library.ts'
import { expect, test as base } from '../support/test.ts'

/** One request; what is left out is as in any correct request. */
interface Call {
  as?: APIRequestContext
  /** The parameters in the path. */
  path?: Record<string, string | number>
  /** Without the question mark. */
  query?: string
  /** An object is sent as JSON, a string or buffer as it is. */
  body?: object | string | Buffer
  type?: string
  headers?: Record<string, string>
  /** How often it is sent; the last answer is the one that counts. */
  times?: number
}

interface Case {
  /** Together they must give every documented success, and no list may be empty in all of them. */
  success: Call | Call[]
  /** What `commonErrors` cannot know. */
  errors?: Record<number, Call | Call[]>
  /** Documented, but not provoked here, and why. */
  skipped?: Record<number, string>
}

interface World {
  admin: User
  reader: User
  anonymous: APIRequestContext
  /** With all metadata, a cover, and annotations and progress of the reader. */
  book: Book
  shelf: number
  bookmark: number
  highlight: number
  /** Also has a note. */
  notedHighlight: number
  note: number
}

type Tools = World & { newUser: (role?: 'admin' | 'contributor' | 'reader') => Promise<User>; add: typeof add }

const COVER = readFileSync(new URL('../fixtures/blue.jpg', import.meta.url))
const MISSING = 999_999_999
const RECTS = [[0.2, 0.3, 0.5, 0.03]]

/** Creates something and returns its id. */
async function add(user: User, path: string, data: object): Promise<number> {
  return (await json<{ id: number }>(await user.api.post(`/api/${path}`, { data }))).id
}

/** A key to send a creation with, and one of which the annotation is deleted already. */
async function keys({ api }: User, path: string, data: object) {
  const headers = () => ({ 'Idempotency-Key': randomUUID() })
  const [again, deleted] = [headers(), headers()]
  const { id } = await json<{ id: number }>(await api.post(`/api/${path}`, { data, headers: deleted }))
  expect((await api.delete(`/api/${path}/${id}`)).status()).toBe(204)
  return { again, deleted }
}

/** Writes a review and returns its id. */
async function review(user: User, book: Book): Promise<number> {
  const data = { rating: 4, comment: 'Untuk uji kontrak.' }
  return (await json<{ id: number }>(await user.api.put(`/api/books/${book.id}/reviews/mine`, { data }))).id
}

/** The token of a new invitation. */
async function invite(admin: User): Promise<string> {
  return (await json<{ token: string }>(await admin.api.post('/api/invitations', { data: {} }))).token
}

const test = base.extend<object, { world: World }>({
  world: [
    async ({ playwright, root }, use) => {
      const { app } = stage()
      const user = async (role: 'admin' | 'reader', name: string) => {
        const account = await createUser(root, role, name)
        return { ...account, api: await signIn(playwright, account) }
      }
      const admin = await user('admin', 'Admin Kontrak')
      const [reader, other] = [await user('reader', 'Rani Kontrak'), await user('reader', 'Budi Kontrak')]
      const anonymous = await playwright.request.newContext({
        baseURL: app,
        extraHTTPHeaders: { Origin: app },
      })

      const book = await upload(admin.api, sample(), COVER)
      await json(await admin.api.patch(`/api/books/${book.id}`, { data: METADATA }))
      const position = { page: 2, percentage: 33.3, client_updated_at: '2026-01-02T03:04:05Z' }
      await json(await reader.api.put(`/api/books/${book.id}/progress`, { data: position }))
      const fillShelf = async (user: User) => {
        const shelf = await add(user, 'shelves', { name: 'Rak kontrak' })
        expect((await user.api.post(`/api/shelves/${shelf}/books/${book.id}`)).ok()).toBe(true)
        return shelf
      }
      const [shelf] = [await fillShelf(reader), await fillShelf(admin)]

      const mark = { book_id: book.id, page: 1, quote: 'yang jalan', rects: RECTS }
      const bookmark = await add(reader, 'bookmarks', { book_id: book.id, page: 3, label: 'Awal' })
      const highlight = await add(reader, 'highlights', mark)
      const notedHighlight = await add(reader, 'highlights', mark)
      await add(reader, 'notes', { book_id: book.id, highlight_id: notedHighlight, body: 'Penting' })
      const note = await add(reader, 'notes', { book_id: book.id, page: 2, body: 'Soal halaman' })
      const shared = await add(other, 'highlights', { ...mark, is_public: true })
      await add(other, 'notes', { book_id: book.id, highlight_id: shared, body: 'Untuk semua' })
      await add(other, 'notes', { book_id: book.id, page: 1, body: 'Halaman ini', is_public: true })

      await use({ admin, reader, anonymous, book, shelf, bookmark, highlight, notedHighlight, note })
      for (const api of [admin.api, reader.api, other.api, anonymous]) await api.dispose()
    },
    { scope: 'worker' },
  ],
})

const METADATA = {
  authors: ['Penulis Kontrak'],
  tags: ['kontrak'],
  series: 'Seri Kontrak',
  series_index: 1.5,
  description: 'Untuk uji kontrak.',
  isbn: '9780306406157',
  publisher: 'Penerbit',
  published_year: 1998,
  language: 'id',
  download_allowed: true,
}

/** The login lock belongs to an address, and nobody else may be locked out here. */
const elsewhere = () => ({
  'X-Forwarded-For': `10.${randomInt(256)}.${randomInt(256)}.${randomInt(256)}`,
})
const LAST_ADMIN = 'the server always has more admins here'

const CASES: Record<string, (tools: Tools) => Promise<Case>> = {
  getHealth: async () => ({ success: {} }),

  // ---- Accounts ----
  login: async ({ newUser }) => {
    const { api, email, password } = await newUser() // not `anonymous`, which would keep the cookie
    const wrong = { as: api, body: { email, password: 'bukan-sandinya' } }
    return {
      success: { as: api, headers: elsewhere(), body: { email, password } },
      errors: {
        401: { ...wrong, headers: elsewhere() },
        429: { ...wrong, headers: elsewhere(), times: 6 },
      },
    }
  },
  logout: async ({ newUser }) => ({ success: { as: (await newUser()).api } }),
  getMe: async () => ({ success: {} }),
  updateMe: async () => ({ success: { body: { display_name: 'Rani Kontrak' } } }),
  changeMyPassword: async ({ newUser }) => {
    const [user, locked] = [await newUser(), await newUser()]
    const wrong = { current_password: 'bukan-sandinya', new_password: 'sandi-yang-baru' }
    return {
      success: { as: user.api, body: { ...wrong, current_password: user.password } },
      errors: { 429: { as: locked.api, body: wrong, times: 6 } },
    }
  },
  listUsers: async () => ({ success: [{}, { query: 'limit=1' }] }),
  createUser: async ({ reader }) => {
    const account = { email: `${unique('baru')}@e2e.test`, password: 'sandi-sementara' }
    return {
      success: { body: account },
      errors: { 409: { body: { ...account, email: reader.email } } },
    }
  },
  getUser: async ({ reader }) => ({ success: { path: { userId: reader.id } } }),
  updateUser: async ({ newUser }) => ({
    success: { path: { userId: (await newUser()).id }, body: { role: 'admin' } },
    skipped: { 409: LAST_ADMIN },
  }),
  deleteUser: async ({ newUser }) => ({
    success: { path: { userId: (await newUser()).id } },
    skipped: { 409: LAST_ADMIN },
  }),
  resetUserPassword: async ({ newUser }) => ({
    success: { path: { userId: (await newUser()).id }, body: { new_password: 'sandi-yang-baru' } },
  }),
  listUserReading: async ({ reader }) => ({
    success: [{ path: { userId: reader.id } }, { path: { userId: reader.id }, query: 'limit=1' }],
  }),
  listUserShelves: async ({ reader }) => ({ success: { path: { userId: reader.id } } }),
  listUserShelfBooks: async ({ reader, admin, shelf }) => ({
    success: { path: { userId: reader.id, shelfId: shelf } },
    // The shelf exists, but not for this user.
    errors: { 404: { path: { userId: admin.id, shelfId: shelf } } },
  }),
  listUserAnnotatedBooks: async ({ reader }) => ({ success: { path: { userId: reader.id } } }),
  getUserBookAnnotations: async ({ reader, book }) => ({
    success: { path: { userId: reader.id, bookId: book.id } },
    errors: { 404: { path: { userId: reader.id, bookId: MISSING } } },
  }),

  // ---- Invitations ----
  listInvitations: async ({ add, admin }) => {
    await add(admin, 'invitations', { label: 'Kontrak' })
    return { success: {} }
  },
  createInvitation: async () => ({ success: [{ body: { label: 'Kontrak' } }, { body: {} }] }),
  withdrawInvitation: async ({ add, admin }) => ({
    success: { path: { invitationId: await add(admin, 'invitations', {}) } },
  }),
  checkInvitation: async ({ admin }) => ({
    success: { body: { token: await invite(admin) } },
    errors: { 404: { body: { token: 'TIDAK-ADA' } } },
  }),
  acceptInvitation: async ({ admin, reader, newUser }) => {
    const { api } = await newUser() // it is logged in as the new user afterwards
    const body = { token: await invite(admin), email: `${unique('tamu')}@e2e.test`, password: 'sandi-pilihan' }
    return {
      success: { as: api, body },
      errors: {
        404: { as: api, body: { ...body, token: 'TIDAK-ADA' } },
        409: { as: api, body: { ...body, email: reader.email } },
      },
    }
  },

  // ---- Books ----
  listBooks: async () => ({
    success: [
      { query: 'q=kontrak' },
      { query: 'limit=1' },
      { query: 'min_rating=1&limit=1' },
      { query: 'sort=series&limit=1' },
      { query: 'uploaded_by_me=true&limit=1' },
      { query: 'language=id&language=en&tag=kontrak&tag=lain&author=Penulis%20Kontrak&publisher=Penerbit' },
    ],
    errors: { 422: { query: 'tag=a&'.repeat(21) } },
  }),
  listContinueReading: async () => ({ success: {} }),
  getBook: async ({ book }) => ({ success: { path: { bookId: book.id } } }),
  updateBook: async ({ admin, book }) => {
    const path = { bookId: (await upload(admin.api, sample())).id }
    return {
      success: [
        { path: { bookId: book.id }, body: METADATA },
        { path, body: { is_private: true } },
      ],
    }
  },
  deleteBook: async ({ admin }) => {
    const book = await upload(admin.api, sample())
    return { success: { path: { bookId: book.id } } }
  },
  updateBooks: async ({ book }) => ({ success: { body: { ids: [book.id], download_allowed: true } } }),
  deleteBooks: async ({ admin }) => {
    const book = await upload(admin.api, sample())
    return { success: { body: { ids: [book.id] } } }
  },
  getBooksDeleteImpact: async ({ book }) => ({ success: { body: { ids: [book.id] } } }),
  getBookFile: async ({ admin, book }) => {
    const path = { bookId: book.id }
    const locked = await upload(admin.api, sample())
    return {
      success: [{ path }, { path, query: 'disposition=attachment' }],
      errors: {
        403: { path: { bookId: locked.id }, query: 'disposition=attachment' },
        422: { path, query: 'disposition=lain' },
      },
    }
  },
  getBookCover: async ({ book }) => ({ success: { path: { bookId: book.id } } }),
  replaceBookCover: async ({ book }) => {
    const call = { path: { bookId: book.id }, type: 'image/jpeg' }
    return {
      success: { ...call, body: COVER },
      errors: { 413: { ...call, body: Buffer.alloc(2 * 1024 * 1024 + 1) } },
      skipped: { 400: 'needs a connection that is cut off, see internal/book/cover_test.go' },
    }
  },
  getBookDeleteImpact: async ({ book }) => ({ success: { path: { bookId: book.id } } }),
  enrichBook: async ({ book }) => {
    const path = { bookId: book.id }
    return {
      success: [],
      errors: {
        422: [{ path, query: `title=${'x'.repeat(501)}` }, { path, query: 'title=' }],
        502: { path },
      },
      skipped: { 200: 'needs a provider, and the tests must not reach any: see internal/book/enrich_test.go' },
    }
  },
  listAuthors: async () => ({
    success: [{ query: 'q=penulis' }, { query: 'limit=1&sort=book_count' }],
    errors: { 422: { query: 'sort=lain' } },
  }),
  listTags: async () => ({ success: { query: 'q=kontrak' } }),
  listSeries: async () => ({ success: { query: 'q=seri' } }),
  listContinueSeries: async ({ admin, reader }) => {
    const series = unique('Seri')
    const books = [await upload(admin.api, sample(), COVER), await upload(admin.api, sample())]
    for (const { id } of books) await json(await admin.api.patch(`/api/books/${id}`, { data: { series } }))
    const finished = { status: 'finished', client_updated_at: '2026-01-02T03:04:05Z' }
    await json(await reader.api.put(`/api/books/${books[0].id}/progress`, { data: finished }))
    return { success: { as: reader.api, query: 'limit=1' }, errors: { 422: { query: 'limit=25' } } }
  },
  listPublishers: async () => ({ success: [{ query: 'q=penerbit' }, { query: 'sort=book_count' }] }),
  listLanguages: async () => ({ success: [{}, { query: 'sort=book_count' }] }),

  // ---- Uploads ----
  createUpload: async ({ newUser }) => {
    const { api } = await newUser('admin')
    const file = { filename: 'buku.pdf', size_bytes: 1000 }
    return {
      success: [{ body: file }, { body: { ...file, is_private: true, cover: { size_bytes: 1000 } } }],
      errors: { 429: { as: api, body: file, times: 31 } },
    }
  },
  completeUpload: async ({ newUser }) => {
    // Not the admin of all tests: each user may only send 30 of these requests per minute.
    const uploader = await newUser('admin')
    const book = sample()
    const [first, again] = [
      await startUpload(uploader.api, book, COVER),
      await startUpload(uploader.api, book),
    ]
    const { upload_id: empty } = await json<{ upload_id: string }>(
      await uploader.api.post('/api/uploads', { data: { filename: 'buku.pdf', size_bytes: 1000 } }),
    )
    const { api } = await newUser('admin')
    // The same file is already there, as a private book of somebody else.
    const hidden = await upload(uploader.api, sample(), undefined, true)
    const { api: contributor } = await newUser('contributor')
    const refused = await startUpload(contributor, hidden)
    return {
      success: [
        { as: uploader.api, path: { uploadId: first } },
        { as: uploader.api, path: { uploadId: again }, body: {} },
      ],
      errors: {
        409: { as: uploader.api, path: { uploadId: empty } },
        422: { as: contributor, path: { uploadId: refused } },
        429: { as: api, path: { uploadId: randomUUID() }, times: 31 },
      },
    }
  },

  // ---- Progress ----
  getProgress: async ({ book, admin }) => {
    const path = { bookId: book.id }
    return { success: [{ path }, { as: admin.api, path }] } // the admin has never opened it
  },
  putProgress: async ({ book }) => {
    const path = { bookId: book.id }
    const body = { page: 3, percentage: 50, client_updated_at: new Date().toISOString() }
    const older = { status: 'finished', client_updated_at: '2026-01-01T00:00:00Z' }
    return { success: [{ path, body }, { path, body: older }] }
  },
  postProgressBeacon: async ({ book }) => {
    const path = { bookId: book.id }
    const body = { page: 3, percentage: 50, client_updated_at: new Date().toISOString() }
    return { success: [{ path, body }, { path, body: JSON.stringify(body), type: 'text/plain' }] }
  },

  // ---- Achievements ----
  recordReading: async ({ book, newUser }) => {
    const { api } = await newUser()
    const now = Date.now()
    const day = (days: number) => new Date(now + days * 86_400_000).toISOString().slice(0, 10)
    const body = { book_id: book.id, day: day(0), pages: [1, 2, 2] }
    const many = Array.from({ length: 500 }, (_, i) => i + 1)
    for (const book_id of [1, 2, 3, 4]) {
      const data = { book_id: MISSING + book_id, day: day(0), pages: many }
      expect((await api.post('/api/reading', { data })).status()).toBe(204)
    }
    return {
      success: [
        { body, times: 2 },
        { body: { ...body, day: day(-89) } },
        { body: { ...body, book_id: MISSING, pages: [100_000] } }, // never 404
      ],
      errors: {
        422: [
          { body: { ...body, day: day(3) } },
          { body: { ...body, day: day(-92) } },
          { body: { ...body, pages: [] } },
          { body: { ...body, pages: [99_999] } }, // beyond the end of the book
          { as: api, body }, // the day is full
        ],
      },
    }
  },

  getAchievements: async ({ admin, reader, newUser }) => {
    const { api } = await newUser()
    const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
    // Of a series of two books, the first one is read to the end. So nothing that can be null is.
    const books = [await upload(admin.api, sample()), await upload(admin.api, sample())]
    const series = unique('Seri')
    for (const [series_index, { id }] of books.entries())
      await json(await admin.api.patch(`/api/books/${id}`, { data: { series, series_index } }))
    const [{ id: book_id }] = books
    for (const [ago, pages] of [[1, [1, 2]], [0, [3, 4, 5, 6]]] as const) {
      const data = { book_id, day: day(-ago), pages }
      expect((await api.post('/api/reading', { data })).status()).toBe(204)
    }
    const done = { status: 'finished', client_updated_at: new Date().toISOString() }
    await json(await api.put(`/api/books/${book_id}/progress`, { data: done }))
    const query = `today=${day(0)}`
    const answer = await json<Record<string, unknown>>(await api.get(`/api/achievements?${query}`))
    expect(answer).toMatchObject({ pages_today: 4, streak: 2, finished: { book: { id: book_id }, days: 2 } })
    expect(answer).toMatchObject({ finished: { next_in_series: { id: books[1].id } } })
    return {
      success: [{ as: api, query }, { as: reader.api, query }],
      errors: {
        400: { query: 'today=%' },
        422: [{ query: '' }, { query: `today=${day(-3)}` }, { query: `today=${day(3)}` }, { query: 'today=besok' }],
      },
    }
  },
  updateAchievements: async ({ newUser }) => {
    const { api } = await newUser()
    const today = new Date().toISOString().slice(0, 10)
    const body = { goal: 30, goal_celebrated_on: today, celebrated_book_id: MISSING }
    const calls = [{ goal: 5 }, { goal_celebrated_on: today }, { celebrated_book_id: MISSING }]
    return {
      success: [{ as: api, body, times: 2 }, ...calls.map((body) => ({ as: api, body }))],
      errors: {
        422: [{ body: {} }, { body: { goal: 7 } }, { body: { goal_celebrated_on: '2026-01-01' } }],
      },
    }
  },

  // ---- Shelves ----
  listShelves: async () => ({ success: {} }),
  createShelf: async () => {
    const body = { name: unique('rak'), is_public: true }
    return { success: { body }, errors: { 409: { body: { name: 'Rak kontrak' } } } }
  },
  getShelf: async ({ shelf }) => ({ success: { path: { shelfId: shelf } } }),
  updateShelf: async ({ add, reader }) => {
    const path = { shelfId: await add(reader, 'shelves', { name: unique('rak') }) }
    return {
      success: { path, body: { name: unique('rak'), is_public: true } },
      errors: { 409: { path, body: { name: 'Rak kontrak' } } },
    }
  },
  deleteShelf: async ({ add, reader }) => ({
    success: { path: { shelfId: await add(reader, 'shelves', { name: unique('rak') }) } },
  }),
  listShelfBooks: async ({ shelf }) => ({ success: { path: { shelfId: shelf } } }),
  addBookToShelf: async ({ add, reader, book }) => {
    const shelfId = await add(reader, 'shelves', { name: unique('rak') })
    return {
      success: { path: { shelfId, bookId: book.id } },
      errors: { 404: { path: { shelfId, bookId: MISSING } } },
    }
  },
  removeBookFromShelf: async ({ add, reader, book }) => {
    const path = { shelfId: await add(reader, 'shelves', { name: unique('rak') }), bookId: book.id }
    expect((await reader.api.post(`/api/shelves/${path.shelfId}/books/${book.id}`)).ok()).toBe(true)
    return { success: { path } }
  },

  // ---- Annotations ----
  getBookAnnotations: async ({ book }) => ({ success: { path: { bookId: book.id } } }),
  listPublicAnnotations: async ({ book }) => ({ success: { path: { bookId: book.id } } }),
  exportBookAnnotations: async ({ book }) => ({ success: { path: { bookId: book.id } } }),
  searchAnnotations: async () => ({
    success: [{}, { query: 'type=page_note' }, { query: 'limit=1' }],
  }),
  listAnnotatedBooks: async () => ({ success: {} }),
  importAnnotations: async ({ book, reader, newUser }) => {
    const file = await (await reader.api.get(`/api/books/${book.id}/annotations/export`)).text()
    // One of the highlights is damaged, for the reasons in the report.
    const body = file.replace('"page":1,', '"page":0,')
    const type = 'text/markdown'
    const [receiver, limited] = [(await newUser()).api, (await newUser()).api]
    const query = 'dry_run=true'
    return {
      success: [
        { as: receiver, type, body, query },
        { as: receiver, type, body },
        { as: receiver, type: 'text/plain', body }, // all of it is there already
      ],
      errors: {
        400: { type, body, query: 'dry_run=ya' },
        413: { type, body: Buffer.alloc(5 * 1024 * 1024 + 1, 'a') },
        422: [
          { type, body: file.replace(/^agam_annotations: 1$/m, 'agam_annotations: 9') },
          { type, body: file.replace(/[0-9a-f]{64}/, '0'.repeat(64)) },
          { type, body: '# Bukan export' },
        ],
        429: { as: limited, type, body: '# Bukan export', query, times: 31 },
      },
    }
  },
  createBookmark: async ({ book, reader }) => {
    const body = { book_id: book.id, page: 5, label: 'Lagi' }
    const { again, deleted } = await keys(reader, 'bookmarks', body)
    return {
      success: [{ body }, { body }, { body, headers: again, times: 2 }], // the second time it is there already
      errors: {
        404: { body: { ...body, book_id: MISSING } },
        410: { body, headers: deleted },
      },
    }
  },
  getBookmark: async ({ bookmark }) => ({ success: { path: { bookmarkId: bookmark } } }),
  updateBookmark: async ({ bookmark }) => ({
    success: { path: { bookmarkId: bookmark }, body: { label: 'Awal' } },
  }),
  deleteBookmark: async ({ add, reader, book }) => ({
    success: { path: { bookmarkId: await add(reader, 'bookmarks', { book_id: book.id, page: 6 }) } },
  }),
  createHighlight: async ({ book, reader }) => {
    const body = { book_id: book.id, page: 1, quote: 'pagi buku', rects: RECTS, color: 'green' }
    const { again, deleted } = await keys(reader, 'highlights', body)
    return {
      success: [{ body }, { body, headers: again, times: 2 }],
      errors: { 404: { body: { ...body, book_id: MISSING } }, 410: { body, headers: deleted } },
    }
  },
  getHighlight: async ({ highlight, notedHighlight }) => ({
    success: [{ path: { highlightId: highlight } }, { path: { highlightId: notedHighlight } }],
  }),
  updateHighlight: async ({ notedHighlight }) => ({
    success: { path: { highlightId: notedHighlight }, body: { color: 'red' } },
  }),
  deleteHighlight: async ({ add, reader, book }) => {
    const mark = { book_id: book.id, page: 1, quote: 'hilang', rects: RECTS }
    return { success: { path: { highlightId: await add(reader, 'highlights', mark) } } }
  },
  createNote: async ({ add, reader, book, notedHighlight }) => {
    const mark = { book_id: book.id, page: 1, quote: 'dicatat', rects: RECTS }
    const [highlight_id, body] = [await add(reader, 'highlights', mark), 'Catatan']
    const pageNote = { book_id: book.id, page: 4, body }
    const { again, deleted } = await keys(reader, 'notes', pageNote)
    return {
      success: [
        { body: pageNote },
        { body: pageNote, headers: again, times: 2 },
        { body: { book_id: book.id, highlight_id, body } },
      ],
      errors: {
        404: { body: { book_id: book.id, highlight_id: MISSING, body } },
        409: { body: { book_id: book.id, highlight_id: notedHighlight, body } },
        410: { body: pageNote, headers: deleted },
      },
    }
  },
  getNote: async ({ note }) => ({ success: { path: { noteId: note } } }),
  updateNote: async ({ note }) => ({ success: { path: { noteId: note }, body: { body: 'Baru' } } }),
  deleteNote: async ({ add, reader, book }) => {
    const id = await add(reader, 'notes', { book_id: book.id, page: 4, body: 'Sementara' })
    return { success: { path: { noteId: id } } }
  },

  // ---- Reviews ----
  listBookReviews: async ({ book, newUser }) => {
    const [writer, other] = [await newUser(), await newUser()]
    for (const user of [writer, other]) await review(user, book)
    const path = { bookId: book.id }
    return { success: [{ path }, { as: writer.api, path, query: 'limit=1' }] } // with `mine` and a cursor
  },
  saveMyReview: async ({ admin, book, newUser }) => {
    const call = { as: (await newUser()).api, path: { bookId: book.id } }
    const body = { rating: 4, comment: 'Bagus' }
    return {
      success: [{ ...call, body }, { ...call, body: { rating: 5 } }], // the second one replaces it
      errors: { 403: { ...call, as: admin.api, body } },
    }
  },
  deleteReview: async ({ admin, book, newUser }) => {
    const [owner, other] = [await newUser(), await newUser()]
    const path = { reviewId: await review(owner, book) }
    return {
      success: [
        { as: owner.api, path },
        { as: admin.api, path: { reviewId: await review(other, book) } },
      ],
      errors: { 403: { as: other.api, path } },
    }
  },
}

/** Differences that the server or the contract still has to repair, by operation and status. */
const KNOWN: Record<string, Record<number, string>> = {
  completeUpload: {
    415: 'A body of another type than JSON is refused like everywhere, but the contract does not say so.',
  },
}

/** Errors that follow from what the contract says about the operation. `valid` would succeed. */
function commonErrors(operation: Operation, { anonymous, reader }: World, valid: Call) {
  const { method, accepts, parameters } = operation
  const errors: Record<number, Call[]> = {}
  const expectError = (status: number, change: Call) => (errors[status] ??= []).push({ ...valid, ...change })
  const inQuery = (name: string) => parameters.some((p) => p.in === 'query' && p.name === name)

  if (operation.needsSession) expectError(401, { as: anonymous })
  if (operation.needsRole) expectError(403, { as: reader.api })
  if (method !== 'GET') expectError(403, { headers: { Origin: 'https://example.com' } })
  // Only the first: taking a book off a shelf where it is not succeeds.
  const target = parameters.find((p) => p.in === 'path')?.name
  if (target) {
    const missing = target === 'uploadId' ? randomUUID() : MISSING
    expectError(404, { path: { ...valid.path, [target]: missing } })
  }
  if (inQuery('cursor')) expectError(400, { query: 'cursor=!' })
  if (inQuery('limit')) {
    expectError(400, { query: 'limit=banyak' })
    expectError(422, { query: 'limit=0' })
  }
  if (accepts.length > 0) expectError(415, { type: 'application/xml', body: '<a/>' })
  if (accepts.includes('application/json')) {
    const type = 'application/json'
    expectError(400, { type, body: '{' })
    expectError(413, { type, body: `{}${' '.repeat(513 * 1024)}` })
    expectError(422, { type, body: { tidak_dikenal: 1 } })
  }
  return errors
}

async function send(operation: Operation, world: World, call: Call): Promise<Answer> {
  const { as, path = {}, query = '', body, headers } = call
  const api = as ?? (operation.needsRole ? world.admin : world.reader).api
  const address = operation.path.replace(/\{(\w+)\}/g, (_, name: string) => String(path[name]))
  const isText = typeof body === 'string' || Buffer.isBuffer(body)
  const type = call.type ?? 'application/json'
  const response = await api.fetch(`${address}?${query}`, {
    method: operation.method,
    headers: { ...(body !== undefined && { 'Content-Type': type }), ...headers },
    // As a buffer, because Playwright changes strings that are not JSON.
    data: body === undefined ? undefined : Buffer.from(isText ? body : JSON.stringify(body)),
    maxRedirects: 0,
  })
  return { status: response.status(), headers: response.headers(), body: await response.text() }
}

const list = <T>(value: T | T[]) => (Array.isArray(value) ? value : [value])
const isSuccess = (status: number) => status < 400

for (const operation of operations) {
  const { id, method, path } = operation
  const known = KNOWN[id] ?? {}

  const prepare = async (world: World, newUser: Tools['newUser']) => {
    expect(CASES, `${id} is in the contract, but has no entry in CASES`).toHaveProperty(id)
    const { success, errors = {}, skipped = {} } = await CASES[id]({ ...world, newUser, add })
    const all = commonErrors(operation, world, list(success)[0] ?? list(errors[502])[0])
    for (const [status, calls] of Object.entries(errors)) {
      all[Number(status)] = [...(all[Number(status)] ?? []), ...list(calls)]
    }
    return { success: list(success), errors: all, skipped }
  }

  test(`${id}: ${method} ${path}`, async ({ world, newUser }) => {
    const { success, errors, skipped } = await prepare(world, newUser)
    const seen = new Set<number>()
    const check = async (call: Call, name: string) => {
      let answer: Answer
      let left = call.times ?? 1
      do {
        answer = await send(operation, world, call)
        seen.add(answer.status)
        if (!(answer.status in known)) expect.soft(mismatches(operation, answer), name).toEqual([])
      } while (--left > 0)
      return answer
    }

    // First, because they must not change anything: then the correct request still succeeds.
    for (const [status, calls] of Object.entries(errors)) {
      for (const call of calls) {
        const answer = await check(call, `as documented for ${status}`)
        expect.soft(answer.status, answer.body).toBe(Number(status))
      }
    }

    const lengths: Record<string, number> = {}
    for (const call of success) {
      const answer = await check(call, 'as documented for a success')
      expect.soft(isSuccess(answer.status), `${answer.status}: ${answer.body}`).toBe(true)
      if (!answer.headers['content-type']?.startsWith('application/json')) continue
      for (const [name, value] of Object.entries(JSON.parse(answer.body) as object)) {
        if (Array.isArray(value)) lengths[name] = Math.max(lengths[name] ?? 0, value.length)
      }
    }
    const empty = Object.keys(lengths).filter((name) => lengths[name] === 0)
    expect.soft(empty, 'lists of which no item was compared').toEqual([])

    const missed = Object.keys(operation.responses)
      .map(Number) // a range like 5XX is not a number
      .filter((status) => status <= 429 && !seen.has(status) && !(status in skipped))
    expect.soft(missed, 'documented, but never seen').toEqual([])
  })

  for (const [status, reason] of Object.entries(known)) {
    test(`${id}: known difference in ${status}`, async ({ world, newUser }) => {
      // Fails as soon as the difference is gone: then remove it from KNOWN.
      test.fail(true, reason)
      const { success, errors } = await prepare(world, newUser)
      const calls = Number(status) < 400 ? success : errors[Number(status)]
      for (const call of calls) {
        const answer = await send(operation, world, call)
        if (answer.status === Number(status)) expect(mismatches(operation, answer)).toEqual([])
      }
    })
  }
}

test('no entry is left over from an operation that is gone', () => {
  const ids = operations.map(({ id }) => id)
  expect(Object.keys({ ...CASES, ...KNOWN }).filter((id) => !ids.includes(id))).toEqual([])
})

test('differences from the contract are noticed', async ({ world }) => {
  const operation = (id: string) => operations.find((o) => o.id === id)!
  const good = await send(operation('getBook'), world, { path: { bookId: world.book.id } })
  const { owner: _, ...book } = JSON.parse(good.body)
  const changed = (change: object) => ({ ...good, body: JSON.stringify({ ...book, ...change }) })
  for (const [answer, expected] of [
    [good, /^$/],
    [changed({ secret: 1 }), /"unevaluatedProperty":"secret"/],
    [changed({ progress: { ...book.progress, secret: 1 } }), /\/progress .*"secret"/],
    [changed({ title: undefined }), /"missingProperty":"title"/],
    [changed({ page_count: '6' }), /\/page_count must be integer/],
    [changed({ created_at: 'kemarin' }), /\/created_at must match format "date-time"/],
    [{ ...good, status: 418 }, /418 is not documented/],
    [{ ...good, headers: { 'content-type': 'text/html' } }, /"text\/html" is not documented/],
    [{ ...good, body: '' }, /not JSON/],
  ] as const) {
    expect(mismatches(operation('getBook'), answer).join('\n')).toMatch(expected)
  }
  const refused = { status: 429, headers: { 'content-type': 'application/json' }, body: '{}' }
  expect(mismatches(operation('createUpload'), refused).join()).toMatch(/Retry-After is missing.*"error"/)
  expect(mismatches(operation('logout'), { ...good, status: 204 }).join()).toMatch(/there is a body/)
  expect(documented(operation('completeUpload'), 503), 'a range').toBeDefined()
})
