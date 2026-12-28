import { png, ratioOf } from '../support/images.ts'
import { json, sample, unique } from '../support/library.ts'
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
  await json(await reader.api.put(`/api/books/${book.id}/reviews/mine`, { data: { rating: 3 } }))
  const page = await openAs(await newUser('admin'))
  await page.goto(`/books/${book.id}`)
  await page.getByRole('button', { name: 'Kelola buku' }).click()
  await page.getByRole('menuitem', { name: 'Hapus buku…' }).click()

  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('1 bookmark, highlight, dan catatan')
  await expect(dialog).toContainText('1 ulasan')
  await expect(dialog).toContainText('milik 1 orang')
  const confirm = dialog.getByRole('button', { name: 'Hapus buku' })
  await expect(confirm).toBeDisabled()
  await dialog.getByLabel(/^Ketik “/).fill(book.title)
  await confirm.click()
  await expect(page.getByText('Buku dihapus')).toBeVisible()
  await expect(page).toHaveURL('/catalog')

  await page.goto(`/books/${book.id}`)
  await expect(page.getByRole('heading', { name: 'Buku tidak ditemukan' })).toBeVisible()
  expect((await reader.api.get(`/api/books/${book.id}/file`)).status()).toBe(404)
})

test('readers download a book only after an admin allows it', async ({ openAs, newUser, newBook }) => {
  const book = await newBook()
  const reader = await newUser()
  const file = `/api/books/${book.id}/file`
  const page = await openAs(reader)
  await page.goto(`/books/${book.id}`)
  await expect(page.getByRole('button', { name: 'Simpan ke rak' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Unduh PDF' })).toBeHidden()
  expect((await reader.api.get(`${file}?disposition=attachment`)).status()).toBe(403)
  // Nor in the PDF viewer of the browser, which can save it.
  expect((await page.goto(file))!.status()).toBe(403)
  await page.goto(`/books/${book.id}`)

  const admin = await openAs(await newUser('admin'))
  await admin.goto(`/admin/books?q=${encodeURIComponent(book.title)}`)
  await admin.getByRole('switch', { name: `Izinkan unduhan ${book.title}` }).click()
  await expect(admin.getByText('Unduhan diizinkan')).toBeVisible()

  await page.reload()
  const download = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Unduh PDF' }).click()
  expect((await download).suggestedFilename()).toBe(`${book.title}.pdf`)
})

test('an admin allows downloads of and deletes many books at once', async ({ openAs, newUser, newBook }) => {
  const word = unique('massal')
  const books = [
    await newBook(sample(`${word} satu`)),
    await newBook(sample(`${word} dua`)),
    await newBook(sample(`${word} tiga`)),
  ]
  const reader = await newUser()
  const allowed = async () => {
    const all = await Promise.all(
      books.map(async ({ id }) => json<{ download_allowed: boolean }>(await reader.api.get(`/api/books/${id}`))),
    )
    return all.map((book) => book.download_allowed)
  }
  await json(await reader.api.post('/api/bookmarks', { data: { book_id: books[0]!.id, page: 2 } }))
  const page = await openAs(await newUser('admin'))
  await page.goto('/admin/books')
  await page.getByRole('searchbox', { name: 'Cari buku' }).fill(word)
  await expect(page.getByRole('row')).toHaveCount(4)
  await page.getByRole('checkbox', { name: 'Pilih semua buku di tabel' }).click()
  await expect(page.getByText('3 dipilih')).toBeVisible()
  await page.getByRole('button', { name: 'Izinkan unduhan', exact: true }).click()
  await expect(page.getByText('Unduhan 3 buku diizinkan')).toBeVisible()
  expect(await allowed()).toEqual([true, true, true])

  await page.getByRole('checkbox', { name: `Pilih ${books[0]!.title}` }).click()
  await page.getByRole('checkbox', { name: `Pilih ${books[1]!.title}` }).click()
  await page.getByRole('button', { name: 'Hapus…' }).click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('1 bookmark, highlight, dan catatan')
  await dialog.getByRole('textbox').fill('hapus 2')
  await dialog.getByRole('button', { name: 'Hapus 2 buku' }).click()
  await expect(page.getByText('2 buku dihapus')).toBeVisible()
  await expect(page.getByRole('link', { name: books[2]!.title, exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: books[0]!.title, exact: true })).toBeHidden()
  for (const [index, status] of [404, 404, 200].entries())
    expect((await reader.api.get(`/api/books/${books[index]!.id}`)).status()).toBe(status)
})
