import { readFileSync } from 'node:fs'
import { stage } from '../harness/env.ts'
import { ratioOf } from '../support/images.ts'
import { sample } from '../support/library.ts'
import { expect, test } from '../support/test.ts'

const LOCKED = readFileSync(
  new URL('../../testdata/pdf/encrypted-user-password.pdf', import.meta.url),
)

test('uploaded books get a cover; duplicates and locked files are recognised', async ({
  openAs,
  newUser,
  newBook,
}) => {
  const [first, second] = [sample(), sample()]
  const existing = await newBook()
  const file = (name: string, buffer: Buffer) => ({ name, mimeType: 'application/pdf', buffer })
  const page = await openAs(await newUser('admin'))
  await page.goto('/admin/upload')
  await page
    .getByLabel('Pilih PDF')
    .setInputFiles([
      file('pertama.pdf', first.pdf),
      file('kedua.pdf', second.pdf),
      file('lagi.pdf', existing.pdf),
      file('terkunci.pdf', LOCKED),
    ])

  const row = (text: string) =>
    page.getByRole('list', { name: 'Daftar unggahan' }).getByRole('listitem').filter({ hasText: text })
  await expect(row(first.title)).toContainText('Ditambahkan')
  await expect(row(second.title)).toContainText('Ditambahkan')
  await expect(row(existing.title)).toContainText('Sudah ada di perpustakaan')
  await expect(row('terkunci')).toContainText(/kata sandi/i)
  await expect(
    page.getByRole('heading', { name: '2 buku ditambahkan' }),
    'the summary counts them',
  ).toBeVisible()
  await expect(row(first.title)).not.toContainText('tanpa sampul')

  // The first page of the PDF, drawn by the browser and fetched back from the storage.
  const fromStorage = page.waitForResponse(
    (response) => response.url().startsWith(stage().storage) && response.ok(),
  )
  await row(first.title).getByRole('link').click()
  await expect(page.getByRole('heading', { name: first.title })).toBeVisible()
  expect(await ratioOf(page.getByRole('article').locator('img'))).toBeCloseTo(595 / 842, 1)
  expect((await fromStorage).headers()['content-type']).toBe('image/jpeg')
})

test('the search finds a book by its title', async ({ openAs, newUser, newBook }) => {
  const [wanted, other] = [await newBook(), await newBook()]
  const page = await openAs(await newUser())
  await page.goto('/catalog')
  const books = page.getByRole('list', { name: 'Buku' })
  await page.getByRole('searchbox', { name: 'Cari buku' }).fill(wanted.title.split(' ')[1])
  await expect(books.getByRole('listitem')).toHaveCount(1)
  await expect(books.getByRole('link', { name: wanted.title })).toBeVisible()

  await page.getByRole('searchbox', { name: 'Cari buku' }).fill('tidakadayangbegini')
  await expect(page.getByRole('link', { name: wanted.title })).toBeHidden()
  await expect(page.getByRole('link', { name: other.title })).toBeHidden()
})
