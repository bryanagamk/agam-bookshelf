import { unique } from '../support/library.ts'
import { expect, test } from '../support/test.ts'

test('an admin creates a user, who can sign in but not manage anything', async ({
  openAs,
  newUser,
  page,
}) => {
  const [email, name] = [`${unique('baru')}@e2e.test`, `Anggota ${unique('a')}`]
  const admin = await openAs(await newUser('admin'))
  await admin.goto('/admin/users')
  await admin.getByRole('button', { name: 'Tambah pengguna' }).click()
  const dialog = admin.getByRole('dialog')
  await dialog.getByLabel('Email').fill(email)
  await dialog.getByLabel('Nama tampilan').fill(name)
  const password = await dialog.getByLabel('Kata sandi sementara').inputValue()
  await dialog.getByRole('button', { name: 'Buat akun' }).click()
  await expect(dialog.getByRole('heading', { name: 'Akun dibuat' })).toBeVisible()
  await expect(dialog).toContainText(password)
  // The dialog warns once that nothing was copied yet.
  await dialog.getByRole('button', { name: 'Selesai' }).click()
  await dialog.getByRole('button', { name: 'Tutup saja' }).click()
  await expect(
    admin.getByRole('list', { name: 'Pengguna' }).getByRole('listitem').filter({ hasText: email }),
  ).toContainText(name)

  await page.goto('/login')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Kata sandi', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Masuk' }).click()
  const navigation = page.getByRole('navigation', { name: 'Navigasi utama' })
  await expect(navigation.getByRole('link', { name: 'Katalog' })).toBeVisible()
  await expect(navigation.getByRole('link', { name: /Kelola|Pengguna/ })).toHaveCount(0)
  expect((await page.request.get('/api/users')).status()).toBe(403)
})
