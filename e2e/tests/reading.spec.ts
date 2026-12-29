import { stage } from '../harness/env.ts'
import { ignoreOffline } from '../support/guard.ts'
import { colorAt } from '../support/images.ts'
import { type Book, jpeg2000Sample, json, sample, type User } from '../support/library.ts'
import type { Reader } from '../support/reader.ts'
import { expect, test } from '../support/test.ts'

/** CHUNK_SIZE of the reader. */
const PART = 256 * 1024

const START = { page: 2, percentage: 33, client_updated_at: '2026-01-01T00:00:00Z' }

/** The position that the server has. */
const storedPage = async ({ api }: User, { id }: Book) =>
  (await json<{ page: number }>(await api.get(`/api/books/${id}/progress`))).page

/** Goes to a page and waits until the server knows. */
async function readOn(reader: Reader, number: number) {
  const saved = reader.page.waitForResponse(
    (r) => r.url().endsWith('/progress') && r.request().method() === 'PUT' && r.ok(),
  )
  await reader.goTo(number)
  await saved
}

test('a book is read from the storage and opens again where the user was', async ({
  openAs,
  newUser,
  newBook,
  read,
}) => {
  // Larger than one part, so that the reader fetches the pages when it needs them.
  const book = await newBook(sample(undefined, 100))
  expect(book.pdf.length).toBeGreaterThan(2 * PART)
  const page = await openAs(await newUser())
  const parts: number[] = []
  page.on('response', (response) => {
    if (response.url().startsWith(stage().storage)) parts.push(response.status())
  })

  await page.goto(`/books/${book.id}`)
  await page.getByRole('link', { name: 'Mulai membaca' }).click()
  await expect(page).toHaveURL(`/read/${book.id}`)
  const reader = await read(page, book)
  await reader.expectAt(1)
  await expect(reader.sheet(1)).toContainText(reader.quote(1, 0, 0))
  expect(await colorAt(reader.sheet(1), 0.01, 0.01), 'paper').toEqual([255, 255, 255])

  await page.getByRole('region', { name: 'Isi dokumen' }).press('ArrowRight')
  await reader.expectAt(2)
  await reader.goTo(60)
  await expect(reader.sheet(60)).toContainText(reader.quote(60, 0, 0))
  expect(parts.length).toBeGreaterThan(1)
  expect(new Set(parts), 'only parts of the file').toEqual(new Set([206]))

  await reader.showControls()
  await page.getByRole('link', { name: 'Kembali ke detail buku' }).click()
  await page.getByRole('link', { name: 'Lanjutkan · hlm. 60' }).click()
  await reader.expectAt(60)
})

test('the position is saved by a beacon when the tab is closed', async ({
  openAs,
  newUser,
  newBook,
  read,
}) => {
  const book = await newBook()
  const user = await newUser()
  const page = await openAs(user)
  const path = `/api/books/${book.id}/progress`
  const stored = () => storedPage(user, book)
  // The answers to the normal way of saving never arrive, nor do its requests.
  await page.addInitScript((path) => {
    const send = window.fetch
    window.fetch = (input, init) =>
      input instanceof Request && input.method === 'PUT' && input.url.endsWith(path)
        ? new Promise(() => {})
        : send(input, init)
  }, path)
  const reader = await read(page, book)
  await reader.goTo(5)
  expect(await stored()).toBe(1)

  await page.close({ runBeforeUnload: true })
  await expect.poll(stored).toBe(5)
})

test('a request that never gets an answer does not hold up the position', async ({
  openAs,
  newUser,
  newBook,
  read,
}) => {
  const [book, user] = [await newBook(), await newUser()]
  await json(await user.api.put(`/api/books/${book.id}/progress`, { data: START }))
  const page = await openAs(user)
  // As when the phone changes networks: the connection is gone, and nobody tells the browser.
  const sent: number[] = []
  await page.route(`**/api/books/${book.id}/progress`, async (route) => {
    if (route.request().method() !== 'PUT') return route.continue()
    sent.push((route.request().postDataJSON() as { page: number }).page)
    if (sent.length > 1) await route.continue()
  })
  const reader = await read(page, book)
  await reader.expectAt(2)
  await reader.goTo(3)
  await expect.poll(() => sent).toEqual([3])
  await reader.goTo(5)
  // After ANSWER_TIMEOUT, see features/reader/progress/send.ts.
  await expect.poll(() => storedPage(user, book), { timeout: 45_000 }).toBe(5)
  expect(sent).toEqual([3, 5])
  await reader.expectAt(5)
})

test('an image in JPEG 2000 is drawn by the WebAssembly decoder', async ({
  openAs,
  newUser,
  newBook,
  read,
}) => {
  const book = await newBook(jpeg2000Sample())
  const page = await openAs(await newUser())
  const requested: string[] = []
  page.context().on('request', (request) => {
    // Not what the service worker downloads for later: that is all of the app.
    if (!request.serviceWorker()) requested.push(new URL(request.url()).pathname)
  })
  const reader = await read(page, book)
  await reader.painted(1)

  const [left, right] = [await colorAt(reader.sheet(1), 0.25, 0.5), await colorAt(reader.sheet(1), 0.75, 0.5)]
  expect(left[0], `red: ${left}`).toBeGreaterThan(left[2] + 100)
  expect(right[2], `blue: ${right}`).toBeGreaterThan(right[0] + 100)
  // Without WebAssembly pdf.js quietly uses a slow copy in JavaScript.
  expect(requested.filter((path) => /openjpeg.*\.wasm$/.test(path))).toHaveLength(1)
  expect(requested.filter((path) => /openjpeg.*\.js$/.test(path))).toEqual([])
})

test('a second device goes on where the first one was, and the first one follows', async ({
  openAs,
  newUser,
  newBook,
  read,
}) => {
  const book = await newBook()
  const user = await newUser()
  const [first, second] = [await openAs(user), await openAs(user)]
  await json(await user.api.put(`/api/books/${book.id}/progress`, { data: START }))
  const phone = await read(first, book)
  await phone.expectAt(2)
  await readOn(phone, 3)

  const tablet = await read(second, book)
  await tablet.expectAt(3)
  await readOn(tablet, 5)
  await expect(phone.sheet(3)).toBeVisible()
  // What the browser says when the user returns to this tab.
  await first.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await phone.expectAt(5)
  await first.getByRole('button', { name: 'Kembali ke hlm. 3' }).click()
  await phone.expectAt(3)
})

test('pages read offline are sent later, unless another device has read on since', async ({
  openAs,
  newUser,
  newBook,
  read,
  problems,
}) => {
  const book = await newBook()
  const user = await newUser()
  const [first, second] = [await openAs(user), await openAs(user)]
  await json(await user.api.put(`/api/books/${book.id}/progress`, { data: START }))
  const phone = await read(first, book)
  await phone.expectAt(2)

  await first.context().setOffline(true)
  await phone.goTo(4)
  expect(await storedPage(user, book)).toBe(2)
  await first.context().setOffline(false)
  await expect.poll(() => storedPage(user, book)).toBe(4)

  await first.context().setOffline(true)
  await phone.goTo(1)
  const tablet = await read(second, book)
  await tablet.expectAt(4)
  await readOn(tablet, 6)
  await first.context().setOffline(false)
  await first.reload()
  await phone.expectAt(6)
  expect(await storedPage(user, book)).toBe(6)
  ignoreOffline(problems)
})
