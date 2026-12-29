// Books on the device: reading without internet, and what happens to what was done meanwhile (AB-051).
import type { APIRequestContext, BrowserContext, Page } from '@playwright/test'
import { stage } from '../harness/env.ts'
import { Deployment } from '../support/deployment.ts'
import { ignoreOffline, watch } from '../support/guard.ts'
import { type Book, json, sample, unique, upload, type User } from '../support/library.ts'
import { PlainBrowser } from '../support/plain-browser.ts'
import { type AnyPage, badge, menu, REPLACED, stored, workersAndCaches } from '../support/pwa.ts'
import { Reader } from '../support/reader.ts'
import { expect, test } from '../support/test.ts'

const MB = 1024 * 1024
const offlineBooks = (page: Page) => page.getByRole('region', { name: 'Buku offline' })
const saveButton = (page: Page) => page.getByRole('button', { name: /^Simpan untuk offline/ })

async function saveOffline(page: Page, book: Book, app = '') {
  await page.goto(`${app}/books/${book.id}`)
  await saveButton(page).click()
  await expect(page.getByRole('button', { name: 'Hapus dari perangkat' })).toBeVisible()
}

/** Opens the app anew without internet, like from the home screen. */
async function openOffline(context: BrowserContext): Promise<Page> {
  await context.setOffline(true)
  for (const page of context.pages()) await page.close()
  const page = await context.newPage()
  await page.goto('/')
  await expect(badge(page)).toBeVisible()
  return page
}

/** From the books of Beranda into the reader. */
async function readFromHome(page: Page, book: Book, isMobile: boolean): Promise<Reader> {
  await offlineBooks(page).getByRole('link', { name: book.title }).click()
  await page.getByRole('link', { name: /^(Mulai membaca|Lanjutkan|Buka buku)/ }).click()
  return new Reader(page, book, isMobile)
}

async function backToHome(reader: Reader) {
  await reader.showControls()
  await reader.page.getByRole('link', { name: 'Kembali ke detail buku' }).click()
  await reader.page.getByRole('link', { name: 'Beranda', exact: true }).first().click()
}

interface Annotations {
  highlights: { id: number; quote: string; color: string; is_public: boolean; note: { body: string } | null }[]
  page_notes: { id: number; body: string; page: number }[]
  bookmarks: { page: number; label: string }[]
}
const annotationsOf = async (api: APIRequestContext, book: Book) =>
  json<Annotations>(await api.get(`/api/books/${book.id}/annotations`))
const pageOf = async (api: APIRequestContext, book: Book) =>
  (await json<{ page: number }>(await api.get(`/api/books/${book.id}/progress`))).page

/** What is left on this device, of anybody. */
const left = (page: AnyPage) =>
  page.evaluate(async () => {
    const books = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const opening = indexedDB.open('agam-offline')
      opening.onerror = () => reject(opening.error!)
      opening.onsuccess = () => {
        const db = opening.result
        const keys = ['books', 'covers', 'annotations', 'chunks'].map(
          (name) =>
            new Promise<IDBValidKey[]>((done) => {
              const request = db.transaction(name).objectStore(name).getAllKeys()
              request.onsuccess = () => done(request.result)
            }),
        )
        void Promise.all(keys).then((all) => {
          db.close()
          resolve(all.flat())
        })
      }
    })
    const waiting = Object.keys(localStorage).filter((key) =>
      /^agam\.reader\.(highlights|notes|changes|progress)\./.test(key),
    )
    return { books: books.length, waiting: waiting.length }
  })

async function writeNote(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Isi catatan' }).fill(text)
  await page.getByRole('button', { name: 'Simpan', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Isi catatan' })).toBeHidden()
}

async function mark(reader: Reader, page: number, first: number, last: number) {
  await reader.select(page, first, last)
  await reader.selectionBar.getByRole('button', { name: 'Tandai' }).click()
  await reader.expectMarkOn(page, first, last)
}

test('two books are read in turns by an app that was opened without internet', async ({
  openAs,
  newUser,
  newBook,
  isMobile,
  problems,
}) => {
  const user = await newUser()
  const [one, two] = [await newBook(), await newBook()]
  const first = await openAs(user)
  await saveOffline(first, one)
  await saveOffline(first, two)
  await stored(first)

  const page = await openOffline(first.context())
  await expect(offlineBooks(page).getByRole('listitem')).toHaveCount(2)
  let reader = await readFromHome(page, one, isMobile)
  await reader.expectAt(1)
  for (let number = 2; number <= 6; number++) await reader.goTo(number)
  await reader.goTo(5)
  await backToHome(reader)
  reader = await readFromHome(page, two, isMobile)
  await reader.expectAt(1)
  for (let number = 2; number <= 6; number++) await reader.goTo(number)
  await reader.goTo(3)
  await backToHome(reader)
  // The one that was read last comes first, and each opens where it was left.
  await expect(offlineBooks(page).getByRole('listitem').first()).toContainText(two.title)
  reader = await readFromHome(page, one, isMobile)
  await reader.expectAt(5)
  await page.reload()
  await reader.expectAt(5)
  await page.goto(`/read/${two.id}`)
  await new Reader(page, two, isMobile).expectAt(3)

  await page.context().setOffline(false)
  await expect.poll(() => pageOf(user.api, one)).toBe(5)
  await expect.poll(() => pageOf(user.api, two)).toBe(3)
  ignoreOffline(problems)
})

test('a catalog without books on the device says how to get them there', async ({
  openAs,
  newUser,
  newBook,
  problems,
}) => {
  const page = await openAs(await newUser())
  const book = await newBook()
  await page.goto('/catalog')
  const link = page.getByRole('link', { name: book.title })
  await expect(link).toBeVisible()
  await stored(page)
  await page.context().setOffline(true)
  await expect(page.getByRole('heading', { name: 'Belum ada buku offline' })).toBeVisible()
  await expect(page.getByText(/Simpan untuk offline/)).toBeVisible()
  await page.context().setOffline(false)
  await expect(link).toBeVisible()
  ignoreOffline(problems)
})

test('everything that was changed offline arrives once, also when the app is closed on the way', async ({
  openAs,
  newUser,
  newBook,
  isMobile,
  problems,
}) => {
  const user = await newUser()
  const book = await newBook()
  const rects = [[0.2, 0.75, 0.3, 0.03]]
  const add = async (path: string, data: object) =>
    (await json<{ id: number }>(await user.api.post(path, { data }))).id
  const old = { book_id: book.id, page: 1, rects }
  await add('/api/highlights', { ...old, quote: 'berganti warna', color: 'yellow' })
  const noted = await add('/api/highlights', { ...old, page: 2, quote: 'bercatatan' })
  await add('/api/notes', { book_id: book.id, highlight_id: noted, body: 'lama' })
  await add('/api/highlights', { ...old, page: 3, quote: 'akan dihapus' })
  await add('/api/bookmarks', { book_id: book.id, page: 4, label: 'dihapus' })
  await add('/api/bookmarks', { book_id: book.id, page: 5, label: 'label lama' })

  const first = await openAs(user)
  await saveOffline(first, book)
  await stored(first)
  const context = first.context()
  let page = await openOffline(context)
  let reader = await readFromHome(page, book, isMobile)
  await reader.expectAt(1)

  // New.
  await mark(reader, 1, 2, 5)
  await expect(page.getByText('Dikirim saat Anda online lagi', { exact: false })).toBeVisible()
  await reader.select(1, 40, 43)
  await reader.selectionBar.getByRole('button', { name: 'Catatan' }).click()
  await writeNote(page, 'ditulis offline')
  await reader.showControls()
  await page.getByRole('button', { name: 'Bookmark halaman ini' }).click()
  // Changed.
  let card = await reader.openMark('berganti warna')
  await card.getByRole('button', { name: 'Hijau' }).click()
  await page.keyboard.press('Escape')
  await reader.goTo(2)
  card = await reader.openMark('bercatatan')
  await card.getByRole('button', { name: /catatan/i }).first().click()
  await writeNote(page, 'baru')
  // Deleted.
  await reader.goTo(3)
  card = await reader.openMark('akan dihapus')
  await card.getByRole('button', { name: 'Hapus' }).click()
  await expect(reader.mark('akan dihapus')).toHaveCount(0)
  const panel = await reader.openPanel('Bookmark')
  await panel.getByRole('button', { name: 'Hapus bookmark halaman 4' }).click()
  await panel.getByRole('button', { name: 'Ubah label bookmark halaman 5' }).click()
  await page.getByRole('textbox', { name: 'Label' }).fill('label baru')
  await page.getByRole('button', { name: 'Simpan', exact: true }).click()
  await expect(page.getByText(/perubahan dikirim begitu tersambung/)).toBeVisible()

  // It is all still there after the app was closed.
  page = await openOffline(context)
  await expect(badge(page)).toContainText('belum terkirim')
  reader = await readFromHome(page, book, isMobile)
  await reader.expectAt(3)
  await expect(reader.mark('akan dihapus')).toHaveCount(0)
  await reader.goTo(1)
  await reader.expectMarkOn(1, 2, 5)

  // The answers to the first of each kind are lost, and the app is closed right then.
  await page.goto('/')
  let lost = 0
  await context.route(/\/api\/(highlights|notes|bookmarks)/, async (route) => {
    if (route.request().method() === 'GET') return route.continue()
    await route.fetch().catch(() => {})
    lost++
    await route.abort().catch(() => {})
  })
  await context.setOffline(false)
  await expect.poll(() => lost).toBeGreaterThan(0)
  await page.close()
  await context.unroute(/\/api\/(highlights|notes|bookmarks)/)

  page = await context.newPage()
  await page.goto('/')
  await expect.poll(() => left(page).then(({ waiting }) => waiting)).toBe(0)
  const { highlights, page_notes, bookmarks } = await annotationsOf(user.api, book)
  const shown = highlights.map(({ quote, color, note }) => [quote, color, note?.body ?? null])
  const colour = highlights.find(({ quote }) => quote === reader.quote(1, 2, 5))?.color
  expect(shown.toSorted()).toEqual(
    [
      [reader.quote(1, 2, 5), colour, null],
      [reader.quote(1, 40, 43), colour, 'ditulis offline'],
      ['berganti warna', 'green', null],
      ['bercatatan', highlights.find(({ id }) => id === noted)?.color, 'baru'],
    ].toSorted(),
  )
  expect(page_notes).toEqual([])
  expect(bookmarks.map(({ page, label }) => [page, label]).toSorted()).toEqual([
    [1, ''],
    [5, 'label baru'],
  ])
  expect(await pageOf(user.api, book)).toBe(1)
  problems.splice(0)
})

test('a highlight that arrives only after the app was opened again is there once', async ({
  openAs,
  newUser,
  newBook,
  isMobile,
  problems,
}) => {
  const user = await newUser()
  const book = await newBook()
  const first = await openAs(user)
  await saveOffline(first, book)
  await stored(first)
  const context = first.context()
  let page = await openOffline(context)
  const reader = await readFromHome(page, book, isMobile)
  await reader.expectAt(1)
  await mark(reader, 1, 2, 5)

  // The first request stays on its way until the app that was opened again has sent the second.
  let isSent = false
  let isOpenAgain = () => {}
  const openAgain = new Promise<void>((resolve) => (isOpenAgain = resolve))
  const arrival = new Promise<number>((resolve) => {
    // Without the option `times`: see `loseRequests` in annotations.spec.ts.
    void context.route('**/api/highlights', async (route) => {
      if (isSent) return route.fallback()
      isSent = true
      await openAgain
      const answer = await route.fetch()
      resolve(answer.status())
      await route.abort().catch(() => {})
    })
  })
  await context.setOffline(false)
  await expect.poll(() => isSent).toBe(true)
  await page.close()
  page = await context.newPage()
  await page.goto('/')
  await expect.poll(() => left(page).then(({ waiting }) => waiting)).toBe(0)
  const quotes = async () =>
    (await annotationsOf(user.api, book)).highlights.map(({ quote }) => quote)
  expect(await quotes()).toEqual([reader.quote(1, 2, 5)])
  problems.splice(0)

  isOpenAgain()
  expect(await arrival).toBeLessThan(300)
  expect(await quotes()).toEqual([reader.quote(1, 2, 5)])
})

test('two devices: the last page wins, and no text is lost', async ({
  openAs,
  newUser,
  newBook,
  isMobile,
  problems,
}) => {
  const user = await newUser()
  const book = await newBook()
  const data = { book_id: book.id, page: 1, quote: 'bersama', rects: [[0.2, 0.75, 0.3, 0.03]] }
  const { id } = await json<{ id: number }>(await user.api.post('/api/highlights', { data }))
  const note = await json<{ id: number }>(
    await user.api.post('/api/notes', { data: { book_id: book.id, highlight_id: id, body: 'awal' } }),
  )
  const phone = await openAs(user)
  await saveOffline(phone, book)
  await stored(phone)
  const page = await openOffline(phone.context())
  const reader = await readFromHome(page, book, isMobile)
  await reader.expectAt(1)
  const card = await reader.openMark('bersama')
  await card.getByRole('button', { name: /catatan/i }).first().click()
  await writeNote(page, 'dari ponsel')
  await reader.goTo(2)

  const laptop = await openAs(user)
  const other = new Reader(laptop, book, isMobile)
  await other.open()
  await other.goTo(6)
  await expect.poll(() => pageOf(user.api, book)).toBe(6)
  await json(await user.api.patch(`/api/notes/${note.id}`, { data: { body: 'dari laptop' } }))

  await page.context().setOffline(false)
  await reader.expectAt(6)
  await expect
    .poll(async () => (await annotationsOf(user.api, book)).highlights[0].note?.body)
    .toBe('dari laptop\n\ndari ponsel')
  expect(await pageOf(user.api, book)).toBe(6)
  ignoreOffline(problems)
})

test('words that are marked again keep their note, although the old highlight is deleted after that', async ({
  openAs,
  newUser,
  newBook,
  isMobile,
  problems,
}) => {
  const user = await newUser()
  const book = await newBook()
  const page = await openAs(user)
  await saveOffline(page, book)
  const reader = new Reader(page, book, isMobile)
  await reader.open()
  await mark(reader, 1, 2, 5)
  const quote = reader.quote(1, 2, 5)
  await expect.poll(async () => (await annotationsOf(user.api, book)).highlights).toHaveLength(1)
  const [old] = (await annotationsOf(user.api, book)).highlights

  await page.context().setOffline(true)
  let card = await reader.openMark(quote)
  await card.getByRole('button', { name: 'Hapus' }).click()
  await expect(reader.mark(quote)).toHaveCount(0)
  await mark(reader, 1, 2, 5)
  card = await reader.openMark(quote)
  await card.getByRole('button', { name: /catatan/i }).first().click()
  await writeNote(page, 'sekali lagi')
  await page.context().setOffline(false)

  await expect.poll(async () => (await left(page)).waiting).toBe(0)
  const { highlights } = await annotationsOf(user.api, book)
  expect(highlights.map(({ quote, note }) => [quote, note?.body])).toEqual([[quote, 'sekali lagi']])
  expect(highlights[0].id).not.toBe(old.id)
  await expect(reader.mark(quote)).toHaveCount(1)
  ignoreOffline(problems)
})

test('a server that answers slowly does not lose where another device is', async ({
  openAs,
  newUser,
  newBook,
  isMobile,
}) => {
  const user = await newUser()
  const book = await newBook()
  const page = await openAs(user)
  await saveOffline(page, book)
  const time = new Date(Date.now() - 60_000).toISOString()
  const elsewhere = { page: 5, percentage: 50, client_updated_at: time }
  await json(await user.api.put(`/api/books/${book.id}/progress`, { data: elsewhere }))

  let answer = () => {}
  const answered = new Promise<void>((resolve) => (answer = resolve))
  const sent: number[] = []
  await page.route(`**/api/books/${book.id}/progress`, async (route) => {
    if (route.request().method() === 'GET') await answered
    else sent.push((route.request().postDataJSON() as { page: number }).page)
    await route.continue()
  })
  await page.goto(`/read/${book.id}`)
  const reader = new Reader(page, book, isMobile)
  await reader.expectAt(1)
  await reader.goTo(2)
  answer()
  await reader.expectAt(5)
  expect(sent).toEqual([])
  expect(await pageOf(user.api, book)).toBe(5)
})

/** A book that is on this device, and a way to hold up and to break everything about its position. */
async function heldUp(page: Page, user: User, book: Book) {
  await saveOffline(page, book)
  let open = () => {}
  let gate: Promise<void> | null = null
  let isBroken = false
  const sent: number[] = []
  await page.route(`**/api/books/${book.id}/progress`, async (route) => {
    await gate
    if (isBroken) return route.fulfill({ status: 502, body: '' })
    if (route.request().method() !== 'GET')
      sent.push((route.request().postDataJSON() as { page: number }).page)
    // The page may be gone by now.
    await route.continue().catch(() => {})
  })
  return {
    sent,
    hold: () => void (gate = new Promise((resolve) => (open = resolve))),
    release: (broken = false) => {
      isBroken = broken
      gate = null
      open()
    },
    readElsewhere: async (number: number) => {
      const time = new Date(Date.now() - 60_000).toISOString()
      const data = { page: number, percentage: number * 10, client_updated_at: time }
      await json(await user.api.put(`/api/books/${book.id}/progress`, { data }))
    },
  }
}

test('what this device had left to send does not turn the page back', async ({
  openAs,
  newUser,
  newBook,
  isMobile,
}) => {
  const user = await newUser()
  const book = await newBook()
  const page = await openAs(user)
  const server = await heldUp(page, user, book)
  const reader = new Reader(page, book, isMobile)

  server.hold()
  await page.goto(`/read/${book.id}`)
  await reader.expectAt(1)
  await reader.goTo(3)
  // Left before the server has answered, and opened again.
  await reader.showControls()
  await page.getByRole('link', { name: 'Kembali ke detail buku' }).click()
  await page.getByRole('link', { name: /^(Mulai membaca|Lanjutkan|Buka buku)/ }).click()
  await reader.expectAt(3)
  await reader.goTo(5)
  server.release()
  await expect.poll(() => pageOf(user.api, book)).toBe(5)
  await reader.expectAt(5)
  await expect.poll(async () => (await left(page)).waiting).toBe(0)
})

for (const [how, fail] of [
  ['with a failure', 'fails'],
  ['only after the page was loaded again', 'reload'],
] as const) {
  test(`a server that answers slowly, and then ${how}, does not lose where another device is`, async ({
    openAs,
    newUser,
    newBook,
    isMobile,
    problems,
  }) => {
    const user = await newUser()
    const book = await newBook()
    const page = await openAs(user)
    const server = await heldUp(page, user, book)
    await server.readElsewhere(5)
    const reader = new Reader(page, book, isMobile)

    server.hold()
    await page.goto(`/read/${book.id}`)
    await reader.expectAt(1)
    await reader.goTo(2)
    if (fail === 'fails') {
      const failed = page.waitForResponse((response) => response.status() === 502)
      server.release(true)
      await failed
      server.release()
      // The next question, here because the user comes back to the tab.
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    } else {
      await page.reload()
      await reader.expectAt(2)
      server.release()
    }
    await reader.expectAt(5)
    await page.getByRole('button', { name: 'Kembali ke hlm. 2' }).waitFor()
    await expect.poll(async () => (await left(page)).waiting).toBe(0)
    expect(server.sent).toEqual([])
    expect(await pageOf(user.api, book)).toBe(5)
    if (fail === 'fails') expect(problems.splice(0).every((problem) => problem.includes('502'))).toBe(true)
  })
}

test('saving goes on where it stopped, also with an address that has expired', async ({
  openAs,
  newUser,
  newBook,
  isMobile,
  problems,
}) => {
  const book = await newBook(sample(undefined, 3, 20 * MB))
  const page = await openAs(await newUser())
  const context = page.context()
  const asked: string[] = []
  let answer: 'cut' | 'expired' | 'normal' = 'normal'
  // Playwright sees only the first address, from which the server leads to the one that expires.
  await context.route(/\/api\/books\/\d+\/file$/, async (route) => {
    const { range } = route.request().headers()
    asked.push(range)
    if (asked.length === 2) answer = 'cut'
    if (answer === 'cut') return route.abort('connectionreset')
    if (answer === 'expired') {
      answer = 'normal'
      return route.fulfill({ status: 403, body: 'Request has expired' })
    }
    return route.continue()
  })
  await page.goto(`/books/${book.id}`)
  await saveButton(page).click()
  await expect.poll(() => asked.length).toBeGreaterThan(1)
  await expect(page.getByRole('progressbar', { name: 'Menyimpan untuk offline' })).toBeVisible()
  await page.close()

  asked.length = 0
  asked.push('')
  answer = 'expired'
  asked.push('')
  const again = await context.newPage()
  await again.goto(`/books/${book.id}`)
  await expect(again.getByRole('button', { name: 'Hapus dari perangkat' })).toBeVisible()
  const ranges = asked.filter(Boolean)
  // The first 8 MB are not asked for again; the first answer was the refusal.
  expect(ranges.slice(0, 2)).toEqual([`bytes=${8 * MB}-${16 * MB - 1}`, `bytes=${8 * MB}-${16 * MB - 1}`])
  expect(ranges).toHaveLength(3)
  await stored(again)
  const offline = await openOffline(context)
  const reader = await readFromHome(offline, book, isMobile)
  await reader.expectAt(1)
  await reader.goTo(3)
  problems.splice(0)
  ignoreOffline(problems)
})

test('a device that is full says so, and keeps what is on it', async ({
  openAs,
  newUser,
  newBook,
  isMobile,
  problems,
}) => {
  const [small, large] = [await newBook(), await newBook(sample(undefined, 2, 12 * MB))]
  const page = await openAs(await newUser())
  await page.goto('/')
  await stored(page)
  const devtools = await page.context().newCDPSession(page)
  const { app: origin } = stage()
  const { usage } = await devtools.send('Storage.getUsageAndQuota', { origin })
  await devtools.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: usage + 5 * MB })
  await saveOffline(page, small)
  await page.goto(`/books/${large.id}`)
  // Too little, and known before.
  await page.evaluate(() => {
    navigator.storage.estimate = () => Promise.resolve({ quota: 9e6, usage: 5e6 })
  })
  await saveButton(page).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Ruang di perangkat tidak cukup' })).toBeVisible()
  // Full while writing.
  await page.evaluate(() => {
    navigator.storage.estimate = () => Promise.resolve({ quota: 9e9, usage: 0 })
  })
  await page.getByRole('button', { name: 'Coba simpan lagi' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Memori perangkat penuh' })).toBeVisible()
  const offline = await openOffline(page.context())
  await expect(offlineBooks(offline).getByRole('listitem')).toHaveCount(1)
  await (await readFromHome(offline, small, isMobile)).expectAt(1)
  ignoreOffline(problems)
})

test('saving can be cancelled, and a book be removed from the device', async ({
  openAs,
  newUser,
  newBook,
}) => {
  const [book, other] = [await newBook(), await newBook()]
  const page = await openAs(await newUser())
  await page.route(/\/api\/books\/\d+\/file$/, () => {}) // no answer
  await page.goto(`/books/${other.id}`)
  await saveButton(page).click()
  await page.getByRole('button', { name: 'Batal menyimpan untuk offline' }).click()
  await expect(saveButton(page)).toBeVisible()
  expect((await left(page)).books).toBe(0)
  await page.unrouteAll()

  await saveOffline(page, book)
  await page.goto('/catalog')
  await expect(page.getByRole('link', { name: book.title }).getByText('Offline', { exact: true })).toBeVisible()
  await page.goto('/profile#buku-offline')
  await expect(offlineBooks(page)).toContainText('1 buku')
  await offlineBooks(page).getByRole('button', { name: `Hapus “${book.title}” dari perangkat` }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Hapus' }).click()
  await expect(offlineBooks(page)).toHaveCount(0)
  expect((await left(page)).books).toBe(0)
})

/** The words on a book that say it is on the device. */
const markOn = (page: Page, book: Book) =>
  page.getByRole('main').getByRole('link', { name: book.title }).getByText('Offline', { exact: true })
const deviceShelf = (page: Page) => page.getByRole('region', { name: 'Di perangkat ini' })

test('books on the device are named in every list, and have a shelf of their own', async ({
  openAs,
  newUser,
  newBook,
  isMobile,
  problems,
}) => {
  const user = await newUser()
  const long = 'Sejarah panjang jalur rempah dan pelabuhan tua di kepulauan Nusantara'
  // In this order, because positions of the same second are ordered by the number of the book.
  const [three, two, one] = [await newBook(), await newBook(), await newBook(sample(`${long} ${Date.now()}`))]
  for (const [index, book] of [three, two, one].entries()) {
    const client_updated_at = new Date(Date.now() - 60_000 * (3 - index)).toISOString()
    const data = { page: 2, percentage: 30, client_updated_at }
    await json(await user.api.put(`/api/books/${book.id}/progress`, { data }))
  }
  // One of the user's own with the same name.
  const own = await json<{ id: number }>(await user.api.post('/api/shelves', { data: { name: 'Offline' } }))
  for (const { id } of [one, three]) await user.api.post(`/api/shelves/${own.id}/books/${id}`)

  const page = await openAs(user)
  await page.goto('/shelves')
  await expect(page.getByRole('region', { name: 'Rak saya' })).toBeVisible()
  await expect(deviceShelf(page)).toHaveCount(0)

  // Another tab follows without being loaded again.
  const other = await page.context().newPage()
  await saveOffline(other, one)
  await expect(deviceShelf(page)).toContainText('1 buku')
  await saveOffline(other, two)
  await expect(deviceShelf(page)).toContainText('2 buku')

  // "Lanjutkan membaca": the large one, a small one, and one that is not on the device.
  await page.goto('/')
  const recent = page.getByRole('region', { name: 'Lanjutkan membaca' })
  const markIn = (book: Book) =>
    recent.getByRole('link', { name: book.title }).getByText('Offline', { exact: true })
  await expect(recent.getByRole('heading', { name: one.title })).toBeVisible()
  await expect(markIn(two)).toBeVisible()
  await expect(markIn(three)).toHaveCount(0)
  const marks = recent.getByText('Offline', { exact: true })
  await expect(marks).toHaveCount(2)
  for (const mark of await marks.all()) await expect(mark).toBeInViewport({ ratio: 1 })

  // The catalog as covers and as a list.
  for (const view of ['grid', 'list']) {
    await page.evaluate((name) => localStorage.setItem('agam.catalog-view', name), view)
    await page.goto(`/catalog?q=${encodeURIComponent(two.title)}`)
    await expect(markOn(page, two)).toBeVisible()
  }
  // A shelf from the server.
  await page.goto(`/shelves/${own.id}`)
  await expect(markOn(page, one)).toBeVisible()
  await expect(page.getByRole('main').getByRole('link', { name: three.title })).toBeVisible()
  await expect(markOn(page, three)).toHaveCount(0)

  // The one of the device: into a book, back, and loaded again.
  await page.goto('/shelves')
  await deviceShelf(page).getByRole('link', { name: 'Offline' }).click()
  await expect(page).toHaveURL(/\/shelves\/offline$/)
  const items = page.getByRole('list', { name: 'Buku', exact: true }).getByRole('listitem')
  await expect(items).toHaveCount(2)
  await expect(items.first()).toContainText(one.title)
  await page.getByRole('link', { name: two.title }).click()
  await expect(page.getByRole('heading', { name: two.title })).toBeVisible()
  await page.reload()
  await page.getByRole('link', { name: 'Rak Offline' }).click()
  await expect(items).toHaveCount(2)
  await page.reload()
  await expect(items).toHaveCount(2)
  await stored(page)

  // Without internet: from the list of shelves to a page that can be read.
  await other.close()
  const offline = await openOffline(page.context())
  await offline.getByRole('navigation').getByRole('link', { name: 'Rak', exact: true }).filter({ visible: true }).click()
  await expect(offline.getByText('Rak lain butuh internet', { exact: false })).toBeVisible()
  await deviceShelf(offline).getByRole('link', { name: 'Offline' }).click()
  await offline.getByRole('main').getByRole('link', { name: two.title }).click()
  await offline.getByRole('link', { name: /^(Mulai membaca|Lanjutkan|Buka buku)/ }).click()
  await new Reader(offline, two, isMobile).expectAt(2)

  // The last ones are removed in another tab while the shelf is open.
  await offline.context().setOffline(false)
  await offline.goto('/shelves/offline')
  const remover = await offline.context().newPage()
  for (const book of [one, two]) {
    await remover.goto(`/books/${book.id}`)
    await remover.getByRole('button', { name: 'Hapus dari perangkat' }).click()
    await remover.getByRole('alertdialog').getByRole('button', { name: 'Hapus' }).click()
    await expect(saveButton(remover)).toBeVisible()
    await expect(offline.getByRole('main').getByRole('link', { name: book.title })).toHaveCount(0)
  }
  await expect(offline.getByText('Belum ada buku offline')).toBeVisible()
  await offline.getByRole('link', { name: 'Rak', exact: true }).filter({ visible: true }).first().click()
  await expect(offline.getByRole('region', { name: 'Rak saya' })).toBeVisible()
  await expect(deviceShelf(offline)).toHaveCount(0)
  ignoreOffline(problems)
})

test('"Lanjutkan membaca" stays on a narrow screen with large letters', async ({
  openAs,
  newUser,
  newBook,
}) => {
  const user = await newUser()
  const books: Book[] = []
  for (const index of [0, 1, 2]) {
    const book = await newBook(sample(`${unique('Pertanggungjawabannyakahsemuanyaitu')}${'panjang'.repeat(8)}`))
    const client_updated_at = new Date(Date.now() - 60_000 * (index + 1)).toISOString()
    const data = { page: 2, percentage: 30, client_updated_at }
    await json(await user.api.put(`/api/books/${book.id}/progress`, { data }))
    books.push(book)
  }
  const page = await openAs(user)
  for (const book of books) await saveOffline(page, book)
  await page.setViewportSize({ width: 320, height: 700 })
  await page.goto('/')
  const recent = page.getByRole('region', { name: 'Lanjutkan membaca' })
  await expect(recent.getByText('Offline', { exact: true })).toHaveCount(3)
  for (const size of ['100%', '150%']) {
    const right = await recent.evaluate((region, fontSize) => {
      document.documentElement.style.fontSize = fontSize
      const inside = [...region.querySelectorAll('*')].map((item) => item.getBoundingClientRect().right)
      return Math.max(...inside) - region.getBoundingClientRect().right
    }, size)
    expect(right, `beyond the edge at ${size}`).toBeLessThanOrEqual(1)
  }
})

test('logging out sends what it can, warns about the rest, and removes everything', async ({
  openAs,
  newUser,
  newBook,
  isMobile,
  problems,
}) => {
  const user = await newUser()
  const book = await newBook()
  const first = await openAs(user)
  await saveOffline(first, book)
  await stored(first)
  // The server takes the position, but not the highlight. From here on, and not just before the
  // connection is back: a request that is with the service worker while the first route is added never
  // leaves the browser, and that can be the one with the position.
  await first.context().route('**/api/highlights', (route) => route.abort())
  let page = await openOffline(first.context())
  const reader = await readFromHome(page, book, isMobile)
  await reader.expectAt(1)
  await mark(reader, 1, 2, 5)
  await reader.goTo(4)

  await page.context().setOffline(false)
  await expect.poll(() => pageOf(user.api, book)).toBe(4)
  await page.goto('/')
  await menu(page, user.name, isMobile)
  await page.getByRole('menuitem', { name: 'Keluar' }).click()
  const question = page.getByRole('alertdialog')
  await expect(question).toContainText('1 perubahan yang belum terkirim')
  await expect(question).toContainText('1 buku offline')
  await question.getByRole('button', { name: 'Batal' }).click()
  await expect(question).toBeHidden()
  expect((await user.api.get('/api/auth/me')).status()).toBe(200)
  expect(await left(page)).toMatchObject({ waiting: 1 })

  await menu(page, user.name, isMobile)
  await page.getByRole('menuitem', { name: 'Keluar' }).click()
  await question.getByRole('button', { name: 'Tetap keluar' }).click()
  await expect(page.getByRole('heading', { name: 'Masuk', level: 1 })).toBeVisible()
  await expect.poll(() => left(page)).toEqual({ books: 0, waiting: 0 })
  expect((await annotationsOf((await newSession(user)).api, book)).highlights).toEqual([])
  page = await openOfflineSignedOut(page)
  await expect(page.getByText(book.title)).toHaveCount(0)
  problems.splice(0)
  ignoreOffline(problems)

  async function newSession(account: typeof user) {
    const { request } = await import('@playwright/test')
    const api = await request.newContext({
      baseURL: stage().app,
      extraHTTPHeaders: { Origin: stage().app },
    })
    const { email, password } = account
    await json(await api.post('/api/auth/login', { data: { email, password } }))
    return { api }
  }
  async function openOfflineSignedOut(old: Page) {
    await old.context().setOffline(true)
    const next = await old.context().newPage()
    await next.goto('/')
    await expect(next.getByText('Butuh internet', { exact: true })).toBeVisible()
    return next
  }
})

test('a session that ended keeps everything for its user, and shows it to nobody else', async ({
  openAs,
  newUser,
  newBook,
  isMobile,
  problems,
}) => {
  const [budi, siti] = [await newUser('reader', 'Budi'), await newUser('reader', 'Siti')]
  const book = await newBook()
  const first = await openAs(budi)
  await saveOffline(first, book)
  await stored(first)
  const page = await openOffline(first.context())
  const reader = await readFromHome(page, book, isMobile)
  await reader.expectAt(1)
  await mark(reader, 1, 2, 5)
  await budi.api.post('/api/auth/logout')

  const signIn = async ({ email, password }: { email: string; password: string }) => {
    await page.getByLabel('Email').fill(email)
    await page.getByLabel('Kata sandi', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Masuk' }).click()
  }
  await page.context().setOffline(false)
  await expect(page.getByRole('heading', { name: 'Masuk', level: 1 })).toBeVisible()
  const kept = await left(page)
  expect(kept.waiting).toBeGreaterThan(0)
  expect(kept.books).toBeGreaterThan(0)

  // Somebody else: the books go, what was not sent stays, unseen.
  await signIn(siti)
  await reader.expectAt(1)
  await expect(reader.mark(reader.quote(1, 2, 5))).toHaveCount(0)
  await expect.poll(() => left(page).then(({ books }) => books)).toBe(0)
  await page.goto('/profile')
  await expect(page.getByText(siti.email)).toBeVisible()
  await expect(offlineBooks(page)).toHaveCount(0)
  await menu(page, 'Siti', isMobile)
  await page.getByRole('menuitem', { name: 'Keluar' }).click()
  await expect(page.getByRole('heading', { name: 'Masuk', level: 1 })).toBeVisible()
  expect((await left(page)).waiting).toBeGreaterThan(0)

  await signIn(budi)
  await expect(page.getByRole('heading', { name: 'Masuk', level: 1 })).toBeHidden()
  await expect.poll(() => left(page).then(({ waiting }) => waiting)).toBe(0)
  await page.goto(`/read/${book.id}`)
  await reader.expectMarkOn(1, 2, 5)
  ignoreOffline(problems)
})

test('a book that was deleted meanwhile is gone, but not what was written about it', async ({
  openAs,
  newUser,
  newBook,
  librarian,
  isMobile,
  problems,
}) => {
  const book = await newBook()
  const first = await openAs(await newUser())
  await saveOffline(first, book)
  await stored(first)
  const page = await openOffline(first.context())
  const reader = await readFromHome(page, book, isMobile)
  await reader.expectAt(1)
  await reader.select(1, 2, 5)
  await reader.selectionBar.getByRole('button', { name: 'Catatan' }).click()
  await writeNote(page, 'Jangan sampai hilang')
  await page.goto('/')
  expect((await librarian.delete(`/api/books/${book.id}`)).ok()).toBe(true)

  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.context().setOffline(false)
  await expect(page.getByText(/tidak lagi tersedia di perpustakaan/).first()).toBeAttached()
  await page.goto('/profile')
  await expect(offlineBooks(page)).toContainText(book.title)
  await offlineBooks(page).getByRole('button', { name: 'Salin tulisan' }).click()
  await expect(page.getByText('Tulisan disalin.')).toBeVisible()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  expect(copied).toContain('Jangan sampai hilang')
  expect(copied).toContain(reader.quote(1, 2, 5))
  await offlineBooks(page).getByRole('button', { name: 'Hapus', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Hapus' }).click()
  await expect(offlineBooks(page)).toHaveCount(0)
  expect((await left(page)).waiting).toBe(0)
  ignoreOffline(problems)
})

test('a new version, and one without a service worker, keep the books and what was not sent', async ({
  playwright,
  browser,
  isMobile,
  viewport,
  problems,
}, testInfo) => {
  const deployment = await Deployment.start(playwright, testInfo.parallelIndex, testInfo.outputDir)
  const profile = testInfo.outputPath('profile')
  const context = await playwright.chromium.launchPersistentContext(profile, testInfo.project.use)
  let device: PlainBrowser | undefined
  try {
    await watch(context, problems)
    const { app } = deployment
    const user = await deployment.newUser('Budi')
    const book = await upload(deployment.root, sample())
    await context.addCookies((await user.api.storageState()).cookies)
    let page = await context.newPage()
    // Closed before it is online. Next to a page that stays open, Chromium now and then leaves the
    // new worker "installed", also without Playwright, although it has called `skipWaiting`. By itself
    // that holds up nothing; with Playwright attached to the workers a navigation can then hang.
    const reopenOnline = async () => {
      await page.close()
      await context.setOffline(false)
      page = await context.newPage()
      await page.goto(`${app}/profile`)
    }
    await saveOffline(page, book, app)
    await stored(page)
    await context.setOffline(true)
    await page.goto(`${app}/read/${book.id}`)
    const reader = new Reader(page, book, isMobile)
    await reader.expectAt(1)
    await mark(reader, 1, 2, 5)
    await page.goto(`${app}/`)

    // The new version finds them, before it has sent anything.
    await context.route('**/api/highlights', (route) => route.abort())
    await deployment.deploy('next')
    await reopenOnline()
    await expect(page.getByRole('heading', { name: 'Profil versi berikutnya' })).toBeVisible()
    await expect(offlineBooks(page)).toContainText(book.title)
    await stored(page)
    await context.setOffline(true)
    await page.goto(`${app}/read/${book.id}`)
    await new Reader(page, book, isMobile).expectMarkOn(1, 2, 5)

    // The app is closed, and opened again in a browser whose workers have no debugger.
    await context.close()
    await deployment.deploy('current', { SERVICE_WORKER: 'off' })
    device = await PlainBrowser.start(browser, testInfo.outputDir, problems, profile)
    const reopened = await device.open('about:blank', viewport)
    await reopened.block(['*/api/highlights'])
    await reopened.goto(`${app}/profile`)
    await expect
      .poll(() => workersAndCaches(reopened), REPLACED)
      .toEqual({ workers: 0, caches: [] })
    expect((await left(reopened)).waiting).toBe(1)
    const listed = () =>
      reopened.evaluate(() => document.getElementById('buku-offline')?.textContent).catch(String)
    await expect.poll(listed).toContain(book.title)
    await reopened.block([])
    await reopened.goto(`${app}/profile`)
    await expect
      .poll(async () => (await annotationsOf(user.api, book)).highlights.map(({ quote }) => quote))
      .toEqual([reader.quote(1, 2, 5)])
    await expect.poll(async () => (await left(reopened)).waiting).toBe(0)
    await expect.poll(listed).toContain(book.title)
  } finally {
    problems.splice(0)
    await device?.close()
    await context.close()
    await deployment.dispose()
  }
})
