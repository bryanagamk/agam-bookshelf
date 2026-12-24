import type { Page } from '@playwright/test'
import type { Reader } from '../support/reader.ts'
import { json } from '../support/library.ts'
import { expect, test } from '../support/test.ts'

/** Marks these words and waits until the server has the highlight. */
async function highlight(reader: Reader, page: number, first: number, last: number) {
  await reader.select(page, first, last)
  const saved = reader.page.waitForResponse(
    (response) => response.url().endsWith('/api/highlights') && response.status() === 201,
  )
  await reader.selectionBar.getByRole('button', { name: 'Tandai' }).click()
  await saved
}

async function writeNote(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Isi catatan' }).fill(text)
  await page.getByRole('button', { name: 'Simpan', exact: true }).click()
  await expect(page.getByText('Catatan disimpan.')).toBeVisible()
}

test('highlight, note and bookmark are still in their place after a reload', async ({
  openAs,
  newUser,
  newBook,
  read,
}) => {
  const page = await openAs(await newUser())
  const reader = await read(page, await newBook())
  await reader.expectAt(1)
  const [plain, noted] = [reader.quote(1, 2, 5), reader.quote(1, 40, 43)]

  await highlight(reader, 1, 2, 5)
  await reader.expectMarkOn(1, 2, 5)
  await reader.select(1, 40, 43)
  await reader.selectionBar.getByRole('button', { name: 'Catatan' }).click()
  await writeNote(page, 'Ini **penting** sekali')
  await reader.showControls()
  await page.getByRole('button', { name: 'Bookmark halaman ini' }).click()
  await page.getByRole('button', { name: 'Beri label' }).click()
  await page.getByRole('textbox', { name: 'Label' }).fill('Awal cerita')
  const labelled = page.waitForResponse(
    (r) => /\/api\/bookmarks\/\d+$/.test(r.url()) && r.request().method() === 'PATCH' && r.ok(),
  )
  await page.getByRole('button', { name: 'Simpan', exact: true }).click()
  await labelled

  await page.reload()
  await reader.expectAt(1)
  await reader.expectMarkOn(1, 2, 5)
  await reader.expectMarkOn(1, 40, 43)
  const card = await reader.openMark(noted)
  await expect(card.getByRole('region', { name: 'Isi catatan' })).toHaveText('Ini penting sekali')
  await expect(card.locator('strong')).toHaveText('penting')
  await page.keyboard.press('Escape')

  const panel = await reader.openPanel()
  await expect(panel).toContainText(plain)
  await page.getByRole('tab', { name: 'Bookmark' }).click()
  await expect(panel).toContainText('Awal cerita')
})

test('others see what is made public, once they switch that on', async ({
  openAs,
  newUser,
  newBook,
  read,
}) => {
  const book = await newBook()
  const [owner, other] = [await newUser('reader', 'Rani Pemilik'), await newUser()]
  const own = await read(await openAs(owner), book)
  await highlight(own, 1, 2, 5)
  await highlight(own, 1, 40, 43)
  const [shared, secret] = [own.quote(1, 2, 5), own.quote(1, 40, 43)]
  const card = await own.openMark(shared)
  await card.getByRole('button', { name: /^Privat/ }).click()
  const published = own.page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok())
  await own.page.getByRole('button', { name: 'Jadikan publik', exact: true }).click()
  await published

  const page = await openAs(other)
  const reader = await read(page, book)
  await reader.expectAt(1)
  await expect(reader.mark(shared)).toHaveCount(0)
  const panel = await reader.openPanel('Publik')
  await panel.getByRole('switch', { name: 'Tampilkan anotasi publik' }).click()
  await expect(panel).toContainText('Rani Pemilik')
  await expect(panel).toContainText(shared)
  await expect(panel).not.toContainText(secret)

  await page.reload() // the choice is remembered, and the panel is out of the way
  await reader.expectMarkOn(1, 2, 5)
  await expect(reader.mark(shared)).toHaveAccessibleName(/^Highlight dari Rani Pemilik/)
  await expect(reader.mark(secret)).toHaveCount(0)
})

test('an export can be imported by somebody else, in the same place', async ({
  openAs,
  newUser,
  newBook,
  read,
}, testInfo) => {
  const book = await newBook()
  const [author, receiver] = [await newUser(), await newUser()]
  const page = await openAs(author)
  const written = await read(page, book)
  await highlight(written, 1, 2, 5)
  await written.select(1, 40, 43)
  await written.selectionBar.getByRole('button', { name: 'Catatan' }).click()
  await writeNote(page, 'Untuk dibagikan')
  await json(await author.api.post('/api/bookmarks', { data: { book_id: book.id, page: 4 } }))

  await page.goto('/annotations')
  const overview = page.getByRole('list', { name: 'Buku dengan anotasi' })
  await overview.getByRole('link', { name: book.title }).click()
  await expect(page).toHaveURL(new RegExp(`/annotations/${book.id}$`))
  await page.getByRole('button', { name: 'Export' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText(book.title)
  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Unduh .md' }).click()
  const file = testInfo.outputPath('anotasi.md')
  await (await download).saveAs(file)

  const other = await openAs(receiver)
  await other.goto('/annotations')
  await other.getByRole('button', { name: 'Import' }).click()
  await other.getByLabel('Berkas anotasi').setInputFiles(file)
  await expect(other.getByRole('heading', { name: 'Pratinjau import' })).toBeVisible()
  await other.getByRole('button', { name: 'Import 3 anotasi' }).click()
  await expect(other.getByRole('heading', { name: 'Import selesai' })).toBeVisible()

  const reader = await read(other, book)
  await reader.expectAt(1)
  await reader.expectMarkOn(1, 2, 5)
  await reader.expectMarkOn(1, 40, 43)
  const card = await reader.openMark(reader.quote(1, 40, 43))
  await expect(card).toContainText('Untuk dibagikan')
  await expect(card.getByRole('button', { name: /^Privat/ })).toBeVisible()
  await other.keyboard.press('Escape')
  await expect(await reader.openPanel('Bookmark')).toContainText('Halaman 4')
})
