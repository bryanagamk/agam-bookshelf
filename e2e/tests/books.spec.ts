import { png, ratioOf } from '../support/images.ts'
import { json, unique } from '../support/library.ts'
import { expect, test } from '../support/test.ts'

test('an admin edits a book and replaces its cover', async ({ openAs, newUser, newBook }) => {
  const book = await newBook()
  const author = `Penulis ${unique('p')}`
  const page = await openAs(await newUser('admin'))
  await page.goto(`/books/${book.id}`)
  await page.getByRole('button', { name: 'Kelola buku' }).click()
  await page.getByRole('menuitem', { name: 'Edit buku' }).click()

  await page.getByLabel('Judul').fill(`${book.title} edisi dua`)
  await page.getByRole('combobox', { name: 'Penulis' }).fill(author)
  await page.getByRole('combobox', { name: 'Penulis' }).press('Enter')
  await page.getByLabel('Tahun terbit').fill('1998')
  await page.getByLabel('Berkas sampul').setInputFiles({
    name: 'sampul.png',
    mimeType: 'image/png',
    buffer: png(200, 300, [20, 90, 160]),
  })
  const preview = page.locator('form img')
  await expect(preview).toHaveAttribute('src', /^blob:/)
  expect(await ratioOf(preview)).toBeCloseTo(2 / 3, 2)
  await page.getByRole('button', { name: 'Simpan', exact: true }).click()

  await expect(page.getByText('Perubahan disimpan')).toBeVisible()
  await expect(page.getByRole('heading', { name: `${book.title} edisi dua` })).toBeVisible()
  await expect(page.getByRole('list', { name: 'Penulis' })).toHaveText(author)
  await expect(page.getByRole('article')).toContainText('1998')
  const cover = page.getByRole('article').locator('img')
  await expect(cover).toHaveAttribute('src', /^\/api\//)
  expect(await ratioOf(cover)).toBeCloseTo(2 / 3, 2)
})

test('a book is put on a new shelf and taken off again', async ({ openAs, newUser, newBook }) => {
  const book = await newBook()
  const shelf = `Rak ${unique('r')}`
  const page = await openAs(await newUser())
  await page.goto(`/books/${book.id}`)
  await page.getByRole('button', { name: 'Simpan ke rak' }).click()
  await page.getByRole('menuitem', { name: 'Rak baru…' }).click()
  await page.getByLabel('Nama rak').fill(shelf)
  await page.getByRole('button', { name: 'Buat rak' }).click()
  await expect(page.getByText(`Disimpan ke “${shelf}”`)).toBeVisible()

  await page.goto('/shelves')
  await page.getByRole('main').getByRole('link', { name: shelf }).click()
  const link = page.getByRole('main').getByRole('link', { name: book.title })
  await expect(link).toBeVisible()
  await link.hover() // with a mouse the button shows up only then
  await page.getByRole('button', { name: `Simpan “${book.title}” ke rak` }).click()
  const removed = page.waitForResponse((r) => r.request().method() === 'DELETE' && r.ok())
  await page.getByRole('menuitem', { name: 'Keluarkan dari rak ini' }).click()
  await expect(link).toBeHidden()
  await removed
  await page.reload()
  await expect(page.getByRole('heading', { name: shelf, level: 1 })).toBeVisible()
  await expect(page.getByText('Rak ini masih kosong')).toBeVisible()
  await expect(link).toBeHidden()
})

test('deleting a book says first what is lost with it', async ({ openAs, newUser, newBook }) => {
  const book = await newBook()
  const reader = await newUser()
  await json(await reader.api.post('/api/bookmarks', { data: { book_id: book.id, page: 2 } }))
  const page = await openAs(await newUser('admin'))
  await page.goto(`/books/${book.id}`)
  await page.getByRole('button', { name: 'Kelola buku' }).click()
  await page.getByRole('menuitem', { name: 'Hapus buku…' }).click()

  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('1 bookmark, highlight, dan catatan')
  await expect(dialog).toContainText('milik 1 orang')
  const confirm = dialog.getByRole('button', { name: 'Hapus buku' })
  await expect(confirm).toBeDisabled()
  await dialog.getByLabel(/^Ketik “/).fill(book.title)
  await confirm.click()
  await expect(page.getByText('Buku dihapus')).toBeVisible()
  await expect(page).toHaveURL('/')

  await page.goto(`/books/${book.id}`)
  await expect(page.getByRole('heading', { name: 'Buku tidak ditemukan' })).toBeVisible()
  expect((await reader.api.get(`/api/books/${book.id}/file`)).status()).toBe(404)
})
