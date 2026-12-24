import { stage } from '../harness/env.ts'
import { colorAt } from '../support/images.ts'
import { jpeg2000Sample, json, sample } from '../support/library.ts'
import { expect, test } from '../support/test.ts'

/** CHUNK_SIZE of the reader. */
const PART = 256 * 1024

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
  const stored = async () => (await json<{ page: number }>(await user.api.get(path))).page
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

test('an image in JPEG 2000 is drawn by the WebAssembly decoder', async ({
  openAs,
  newUser,
  newBook,
  read,
}) => {
  const book = await newBook(jpeg2000Sample())
  const page = await openAs(await newUser())
  const requested: string[] = []
  page.context().on('request', (request) => requested.push(new URL(request.url()).pathname))
  const reader = await read(page, book)
  await reader.painted(1)

  const [left, right] = [await colorAt(reader.sheet(1), 0.25, 0.5), await colorAt(reader.sheet(1), 0.75, 0.5)]
  expect(left[0], `red: ${left}`).toBeGreaterThan(left[2] + 100)
  expect(right[2], `blue: ${right}`).toBeGreaterThan(right[0] + 100)
  // Without WebAssembly pdf.js quietly uses a slow copy in JavaScript.
  expect(requested.filter((path) => /openjpeg.*\.wasm$/.test(path))).toHaveLength(1)
  expect(requested.filter((path) => /openjpeg.*\.js$/.test(path))).toEqual([])
})
