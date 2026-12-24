import { sample, unique } from '../support/library.ts'
import { expect, test } from '../support/test.ts'

test('a contributor uploads a book, edits and deletes it, but no others', async ({
  openAs,
  newUser,
  newBook,
}) => {
  const [mine, foreign] = [sample(), await newBook()]
  const contributor = await newUser('contributor')
  const page = await openAs(contributor)
  await page.goto('/')
  const navigation = page.getByRole('navigation', { name: 'Navigasi utama' })
  await expect(navigation.getByRole('link', { name: /Kelola|Pengguna/ })).toHaveCount(0)
  await navigation.getByRole('link', { name: /^Unggah/ }).click()
  await page
    .getByLabel('Pilih PDF')
    .setInputFiles({ name: 'milikku.pdf', mimeType: 'application/pdf', buffer: mine.pdf })
  const row = page.getByRole('list', { name: 'Daftar unggahan' }).getByRole('listitem')
  await expect(row).toContainText('Ditambahkan')
  await row.getByRole('link').click()
  await expect(page.getByRole('heading', { name: mine.title })).toBeVisible()

  await page.getByRole('button', { name: 'Kelola buku' }).click()
  await page.getByRole('menuitem', { name: 'Edit buku' }).click()
  const title = unique('Judul baru ')
  await page.getByLabel('Judul', { exact: true }).fill(title)
  await page.getByRole('button', { name: 'Simpan', exact: true }).click()
  await expect(page.getByRole('heading', { name: title })).toBeVisible()

  await page.getByRole('button', { name: 'Kelola buku' }).click()
  await page.getByRole('menuitem', { name: /Hapus buku/ }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Hapus buku' }).click()
  await expect(page.getByText('Buku dihapus')).toBeVisible()

  await page.goto(`/books/${foreign.id}`)
  await expect(page.getByRole('heading', { name: foreign.title })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Simpan ke rak' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Kelola buku' })).toHaveCount(0)
  await page.goto(`/books/${foreign.id}/edit`)
  await expect(page.getByRole('heading', { name: 'Buku ini bukan unggahan Anda' })).toBeVisible()
  const refused = await contributor.api.patch(`/api/books/${foreign.id}`, { data: { title: 'X' } })
  expect(refused.status()).toBe(403)
  expect((await contributor.api.get('/api/users')).status()).toBe(403)
})
