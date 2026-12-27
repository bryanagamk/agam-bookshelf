import type { Page } from '@playwright/test'
import { ignoreOffline } from '../support/guard.ts'
import { json } from '../support/library.ts'
import type { Reader } from '../support/reader.ts'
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

test('an admin deletes what somebody else made public, for everybody; a reader cannot', async ({
  openAs,
  newUser,
  newBook,
  read,
}) => {
  const book = await newBook()
  const [owner, reader, admin] = [
    await newUser('reader', 'Rani Pemilik'),
    await newUser(),
    await newUser('admin'),
  ]
  const mark = async (quote: string, y: number, is_public: boolean) => {
    const data = { book_id: book.id, page: 1, quote, rects: [[0.2, y, 0.5, 0.03]], is_public }
    return (await json<{ id: number }>(await owner.api.post('/api/highlights', { data }))).id
  }
  const [shared, secret] = [await mark('untuk semua', 0.3, true), await mark('rahasia', 0.5, false)]
  const body = '**penting** <img src=x onerror=alert(1)>'
  const note = { book_id: book.id, highlight_id: shared, body }
  await json(await owner.api.post('/api/notes', { data: note }))
  const path = `/api/books/${book.id}/annotations`

  const others = await read(await openAs(reader), book)
  await others.expectAt(1)
  await others.showPublic()
  const seen = await others.openMark('untuk semua')
  await expect(seen).toHaveAccessibleName('Highlight dari Rani Pemilik')
  await expect(seen.locator('strong')).toHaveText('penting')
  await expect(seen.locator('img'), 'HTML stays text').toHaveCount(0)
  await expect(seen.getByRole('button')).toHaveText(['Salin'])
  await others.page.keyboard.press('Escape')
  expect((await reader.api.delete(`/api/highlights/${shared}`)).status()).toBe(403)

  const page = await openAs(admin)
  const moderator = await read(page, book)
  await moderator.expectAt(1)
  await moderator.showPublic()
  await expect(moderator.mark('untuk semua')).toBeVisible()
  for (const { page: shown } of [others, moderator]) {
    await expect(shown.getByRole('button', { name: /rahasia/ })).toHaveCount(0)
  }
  for (const { api } of [reader, admin]) {
    expect(await (await api.get(`${path}/public`)).text()).not.toContain('rahasia')
    expect((await api.delete(`/api/highlights/${secret}`)).status()).toBe(404)
  }

  const card = await moderator.openMark('untuk semua')
  await card.getByRole('button', { name: 'Hapus' }).click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('hilang untuk semua orang, juga dari akun Rani Pemilik')
  await dialog.getByRole('button', { name: 'Batal' }).click()
  await expect(dialog).toBeHidden()
  await expect(moderator.mark('untuk semua')).toBeVisible()
  await card.getByRole('button', { name: 'Hapus' }).click()
  await dialog.getByRole('button', { name: 'Hapus' }).click()
  await expect(page.getByText('Highlight publik dihapus.')).toBeVisible()
  await expect(moderator.mark('untuk semua')).toHaveCount(0)
  await expect(page.locator('body'), 'the focus is not lost').not.toBeFocused()

  const reloaded = others.page.waitForResponse((r) => r.url().endsWith(`${path}/public`) && r.ok())
  await others.page.reload()
  await reloaded
  await others.expectAt(1)
  await expect(others.mark('untuk semua')).toHaveCount(0)
  await expect(await others.openPanel('Publik')).toContainText('Belum ada anggota lain')
  const left = await json<{ highlights: { id: number }[] }>(await owner.api.get(path))
  expect(left.highlights.map(({ id }) => id), 'its owner keeps the rest').toEqual([secret])
})

test('a highlight made without a connection is saved on the next visit, once', async ({
  openAs,
  newUser,
  newBook,
  read,
  problems,
}) => {
  const book = await newBook()
  const user = await newUser()
  const page = await openAs(user)
  const reader = await read(page, book)
  await reader.expectAt(1)
  await page.context().setOffline(true)
  await reader.select(1, 2, 5)
  await reader.selectionBar.getByRole('button', { name: 'Tandai' }).click()
  await expect(page.getByText('Tersimpan di perangkat ini', { exact: false })).toBeVisible()
  ignoreOffline(problems)

  await page.context().setOffline(false)
  await page.reload()
  await reader.expectAt(1)
  await reader.expectMarkOn(1, 2, 5)
  const stored = async () => {
    const path = `/api/books/${book.id}/annotations`
    const { highlights } = await json<{ highlights: { quote: string }[] }>(await user.api.get(path))
    return highlights.map(({ quote }) => quote)
  }
  await expect.poll(stored).toEqual([reader.quote(1, 2, 5)])
  await page.reload()
  await reader.expectMarkOn(1, 2, 5)
  expect(await stored()).toHaveLength(1)
})
